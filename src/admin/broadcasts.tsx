/**
 * Broadcasts: compose (email or Bluesky DM), test, send, history and Retry
 * (ported from buildtreat's EmailPanel, ExtraRecipients, BroadcastHistory).
 *
 * Each requestId is the broadcast's idempotency key, and it belongs to
 * one exact message (channel, audience, extras, subject, body). Sending
 * that same message again (a double click, a retry after a network error)
 * reuses it, so the server answers 409 "already sent" instead of
 * delivering twice. Editing anything after a failed attempt makes it a
 * different message with a new id, so a 409 always means this text went out.
 */
import { Badge, Button, Checkbox, Input, InputArea, Select } from "@cloudflare/kumo";
import { ArrowClockwise, Eye, PaperPlaneTilt } from "@phosphor-icons/react";
import * as React from "react";

import { ApiError, call, messageOf, ROLE } from "./api.js";
import { EmptyState, ErrorBanner, formatDateTime, Loading, PageHeader, RequireRole, StatusNote } from "./ui.js";

type Channel = "email" | "dm";
type AudienceId = "invited" | "confirmed" | "declined" | "no_response" | "waitlist";

interface Person {
	key: string;
	did: string | null;
	handle: string | null;
	email: string | null;
	invited: boolean;
	status: "confirmed" | "declined" | null;
}

interface Audiences {
	people: Person[];
	audiences: Array<{ id: AudienceId; label: string; counts: Record<Channel, number> }>;
	channels: Record<Channel, boolean>;
}

interface Summary {
	id: string;
	channel: Channel;
	subject: string;
	body: string;
	audience: AudienceId | null;
	extras: string[];
	createdAt: string;
	recipientCount: number;
	counts: { pending: number; sent: number; failed: number };
}

interface Recipient {
	key: string;
	did: string | null;
	handle: string | null;
	email: string | null;
	status: "pending" | "sent" | "failed";
	errorCode: string | null;
	detail: string | null;
	attempts?: number;
}

const DM_MAX = 1000;
const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const graphemes = (s: string) => (segmenter ? [...segmenter.segment(s)].length : [...s].length);

/** What this page calls the fields the server checks. */
const FIELD_LABELS = { body: "Message", extras: "Also include", to: "Test recipient" };

const newRequestId = () => crypto.randomUUID();

const SETUP: Record<Channel, string> = {
	email: "Email isn't set up yet. Install an EmDash email provider plugin (for example comail), then select it under Settings → Email.",
	dm: "DMs aren't set up yet. On the sending Bluesky account, create an app password with “Allow access to your direct messages” checked, then enter the handle and app password in this plugin's settings.",
};

const personName = (p: Person) => p.handle ?? p.email ?? p.did ?? p.key;
const describe = (b: Summary) => (b.channel === "email" ? b.subject : b.body.slice(0, 60) + (b.body.length > 60 ? "…" : ""));

function Compose({ data, onSent }: { data: Audiences; onSent: () => void }) {
	const [channel, setChannel] = React.useState<Channel>(data.channels.email || !data.channels.dm ? "email" : "dm");
	const [audience, setAudience] = React.useState<AudienceId | "">("invited");
	const [subject, setSubject] = React.useState("");
	const [body, setBody] = React.useState("");
	const [picked, setPicked] = React.useState<string[]>([]);
	const [find, setFind] = React.useState("");
	const [others, setOthers] = React.useState("");
	const [testTo, setTestTo] = React.useState("");
	// The requestId and the exact payload it was first used for.
	const attempt = React.useRef<{ id: string; key: string } | null>(null);
	const [busy, setBusy] = React.useState(false);
	const [error, setError] = React.useState<string | null>(null);
	const [note, setNote] = React.useState<string | null>(null);

	const available = data.channels[channel];
	const typed = others.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
	const extras = [...picked, ...typed.filter((t) => !picked.includes(t))];
	const count = audience ? (data.audiences.find((a) => a.id === audience)?.counts[channel] ?? 0) : 0;
	const length = graphemes(body);
	const tooLong = channel === "dm" && length > DM_MAX;
	const ready = available && body.trim() !== "" && (channel === "dm" || subject.trim() !== "") && !tooLong && (audience !== "" || extras.length > 0);
	const matches = find.trim()
		? data.people.filter((p) => !picked.includes(p.key) && [p.handle, p.email, p.did].some((v) => v?.toLowerCase().includes(find.trim().toLowerCase()))).slice(0, 8)
		: [];

	const reset = () => {
		setSubject("");
		setBody("");
		setPicked([]);
		setOthers("");
		setFind("");
		attempt.current = null;
	};

	const send = async () => {
		const who = audience ? `${count}${extras.length ? ` + ${extras.length} added` : ""}` : `${extras.length}`;
		if (!window.confirm(`Send this ${channel === "email" ? "email" : "Bluesky DM"} to ${who} people now?`)) return;
		setBusy(true);
		setError(null);
		setNote(null);
		const payload = { channel, audience: audience || null, extras, ...(channel === "email" ? { subject } : {}), body };
		const key = JSON.stringify(payload);
		if (attempt.current?.key !== key) attempt.current = { id: newRequestId(), key };
		try {
			const res = await call<{ message: string }>("broadcasts/send", { ...payload, requestId: attempt.current.id });
			setNote(res.message);
			reset();
			onSent();
		} catch (e) {
			if (e instanceof ApiError && e.status === 409 && /already sent/i.test(e.message)) {
				setNote("That message was already sent. See it in the history below.");
				reset();
				onSent();
			} else {
				// Sending this same message again reuses its requestId, so it can't double-send.
				// A 400 for unusable extras already names them ("Can't send to: …").
				setError(messageOf(e, "The broadcast couldn't be sent.", FIELD_LABELS));
			}
		} finally {
			setBusy(false);
		}
	};

	const test = async () => {
		setBusy(true);
		setError(null);
		setNote(null);
		try {
			const res = await call<{ message: string }>("broadcasts/test", { channel, to: testTo, ...(channel === "email" ? { subject } : {}), body });
			setNote(res.message);
		} catch (e) {
			setError(messageOf(e, "The test couldn't be sent.", FIELD_LABELS));
		} finally {
			setBusy(false);
		}
	};

	return (
		<section className="space-y-4 rounded-lg border p-4" aria-labelledby="compose-heading">
			<h2 id="compose-heading" className="text-lg font-semibold">
				New broadcast
			</h2>
			<div className="flex gap-2" role="group" aria-label="Send as">
				{(["email", "dm"] as const).map((c) => (
					<Button key={c} variant={c === channel ? "primary" : "outline"} aria-pressed={c === channel} disabled={!data.channels[c]} onClick={() => setChannel(c)}>
						{c === "email" ? "Email" : "Bluesky DM"}
					</Button>
				))}
			</div>
			{(["email", "dm"] as const)
				.filter((c) => !data.channels[c])
				.map((c) => (
					<p key={c} className="text-kumo-subtle text-sm">
						{SETUP[c]}
					</p>
				))}
			<ErrorBanner message={error} />
			<StatusNote message={note} />

			<Select
				label="Audience"
				hideLabel={false}
				value={audience}
				onValueChange={(v) => setAudience((v ?? "") as AudienceId | "")}
				items={[
					...data.audiences.map((a) => ({ label: `${a.label} (${a.counts[channel]})`, value: a.id })),
					{ label: "Nobody: only the people added below", value: "" },
				]}
			/>

			<fieldset className="space-y-2">
				<legend className="text-sm font-medium">Also include</legend>
				<Input label="Find people" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Handle, email or DID" />
				{matches.map((p) => (
					<Checkbox
						key={p.key}
						label={`${personName(p)}${channel === "email" && !p.email ? " (no email)" : ""}`}
						checked={false}
						onCheckedChange={(c) => c && setPicked((list) => [...list, p.key])}
					/>
				))}
				{picked.map((key) => {
					const p = data.people.find((x) => x.key === key);
					return <Checkbox key={key} label={p ? personName(p) : key} checked onCheckedChange={(c) => !c && setPicked((list) => list.filter((k) => k !== key))} />;
				})}
				<InputArea
					label="Others"
					description={channel === "email" ? "Email addresses, one per line." : "Handles or DIDs, one per line."}
					rows={2}
					value={others}
					onChange={(e) => setOthers(e.target.value)}
				/>
			</fieldset>

			{channel === "email" ? <Input label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} /> : null}
			<InputArea
				label="Message"
				rows={8}
				value={body}
				onChange={(e) => setBody(e.target.value)}
				description={
					channel === "email"
						? "Light markdown: ## Heading, - item, 1. item, **bold**, _italic_, [label](https://…). The plain-text version keeps your markup as typed."
						: "Links become tappable. Only people who allow DMs from anyone, or who follow the sending account, can be reached; anyone else shows as failed in the history."
				}
			/>
			{channel === "dm" ? (
				<p className={tooLong ? "text-kumo-danger text-sm" : "text-kumo-subtle text-sm"} aria-live="polite">
					{length} / {DM_MAX} characters
				</p>
			) : null}

			<div className="flex flex-wrap items-end gap-3">
				<Input label={channel === "email" ? "Test address" : "Test handle"} value={testTo} placeholder={channel === "email" ? "you@example.com" : "you.bsky.social"} onChange={(e) => setTestTo(e.target.value)} />
				<Button variant="outline" disabled={busy || !available || !testTo.trim() || !body.trim()} onClick={() => void test()}>
					Send test
				</Button>
				<Button icon={<PaperPlaneTilt aria-hidden="true" />} disabled={busy || !ready} onClick={() => void send()}>
					Send
				</Button>
			</div>
		</section>
	);
}

function History({ items, onChanged }: { items: Summary[]; onChanged: (message: string) => void }) {
	const [open, setOpen] = React.useState<string | null>(null);
	const [rows, setRows] = React.useState<Recipient[] | null>(null);
	const [error, setError] = React.useState<string | null>(null);

	// The broadcast whose recipients are showing: a slower answer for another one is dropped.
	const openRef = React.useRef<string | null>(null);

	const view = async (id: string) => {
		if (open === id) {
			openRef.current = null;
			setOpen(null);
			return;
		}
		openRef.current = id;
		setOpen(id);
		setRows(null);
		setError(null);
		try {
			const res = await call<{ broadcast: { recipients: Recipient[] } }>("broadcasts/get", { id });
			if (openRef.current === id) setRows(res.broadcast.recipients);
		} catch (e) {
			if (openRef.current !== id) return;
			setError(messageOf(e, "Recipients couldn't be loaded."));
			openRef.current = null;
			setOpen(null);
		}
	};

	const retry = async (b: Summary) => {
		if (!window.confirm(`Send “${describe(b)}” to the ${b.counts.pending + b.counts.failed} recipients it hasn't reached yet?`)) return;
		setError(null);
		try {
			const res = await call<{ message: string }>("broadcasts/retry", { id: b.id });
			onChanged(res.message);
		} catch (e) {
			setError(messageOf(e, "Retry didn't start."));
		}
	};

	if (!items.length) return <EmptyState title="No broadcasts sent yet." />;
	return (
		<div className="space-y-3">
			<ErrorBanner message={error} />
			<div className="overflow-x-auto rounded-lg border">
				<table className="w-full text-sm">
					<caption className="sr-only">Past broadcasts</caption>
					<thead>
						<tr className="border-b">
							<th className="p-3 text-start font-medium">Sent</th>
							<th className="p-3 text-start font-medium">Message</th>
							<th className="p-3 text-start font-medium">Delivered</th>
							<th className="p-3 text-end font-medium">
								<span className="sr-only">Actions</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{items.map((b) => (
							<React.Fragment key={b.id}>
								<tr className="border-b">
									<td className="p-3">
										<div>{formatDateTime(b.createdAt)}</div>
										<Badge variant="secondary">{b.channel === "email" ? "Email" : "DM"}</Badge>
									</td>
									<td className="p-3">{describe(b)}</td>
									<td className="p-3">
										{b.counts.sent} sent
										{b.counts.failed ? `, ${b.counts.failed} failed` : ""}
										{b.counts.pending ? `, ${b.counts.pending} not yet` : ""}
									</td>
									<td className="p-3">
										<div className="flex justify-end gap-1">
											<Button variant="ghost" shape="square" aria-expanded={open === b.id} aria-label={`View recipients of ${describe(b)}`} onClick={() => void view(b.id)}>
												<Eye aria-hidden="true" />
											</Button>
											{b.counts.pending + b.counts.failed > 0 ? (
												<Button variant="outline" size="sm" icon={<ArrowClockwise aria-hidden="true" />} aria-label={`Retry ${describe(b)}`} onClick={() => void retry(b)}>
													Retry
												</Button>
											) : null}
										</div>
									</td>
								</tr>
								{open === b.id ? (
									<tr>
										<td colSpan={4} className="p-3">
											{rows === null ? (
												<Loading />
											) : (
												<table className="w-full text-sm">
													<caption className="sr-only">Recipients</caption>
													<thead>
														<tr>
															<th className="p-2 text-start font-medium">Recipient</th>
															<th className="p-2 text-start font-medium">Status</th>
															<th className="p-2 text-start font-medium">Error</th>
														</tr>
													</thead>
													<tbody>
														{rows.map((r) => (
															<tr key={r.key}>
																<td className="p-2">{r.handle ?? r.email ?? r.did ?? r.key}</td>
																<td className="p-2">
																	<Badge variant={r.status === "sent" ? "success" : r.status === "failed" ? "error" : "secondary"}>
																		{r.status === "pending" ? "Not yet" : r.status === "sent" ? "Sent" : "Failed"}
																	</Badge>
																</td>
																<td className="p-2">
																	{r.errorCode ? <code>{r.errorCode}</code> : null}
																	{r.detail ? <div className="text-kumo-subtle text-xs">{r.detail}</div> : null}
																</td>
															</tr>
														))}
													</tbody>
												</table>
											)}
										</td>
									</tr>
								) : null}
							</React.Fragment>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}

function Broadcasts() {
	const [data, setData] = React.useState<Audiences | null>(null);
	const [history, setHistory] = React.useState<Summary[] | null>(null);
	const [error, setError] = React.useState<string | null>(null);
	const [note, setNote] = React.useState<string | null>(null);

	const loadHistory = React.useCallback(async () => {
		try {
			setHistory((await call<{ broadcasts: Summary[] }>("broadcasts/list")).broadcasts);
		} catch (e) {
			setError(messageOf(e, "History couldn't be loaded."));
			setHistory([]);
		}
	}, []);

	React.useEffect(() => {
		void (async () => {
			try {
				setData(await call<Audiences>("broadcasts/audiences"));
			} catch (e) {
				setError(messageOf(e, "Audiences couldn't be loaded."));
			}
		})();
		void loadHistory();
	}, [loadHistory]);

	return (
		<div className="space-y-6">
			<PageHeader title="Broadcasts" description="Message guests by email or Bluesky DM. Sends go one at a time; if one stops partway, Retry picks up where it left off." />
			<ErrorBanner message={error} />
			<StatusNote message={note} />
			{data ? <Compose data={data} onSent={() => void loadHistory()} /> : <Loading />}
			<section className="space-y-3" aria-labelledby="history-heading">
				<h2 id="history-heading" className="text-lg font-semibold">
					History
				</h2>
				{history === null ? (
					<Loading />
				) : (
					<History
						items={history}
						onChanged={(m) => {
							setNote(m);
							void loadHistory();
						}}
					/>
				)}
			</section>
		</div>
	);
}

export function BroadcastsPage() {
	return (
		<RequireRole min={ROLE.ADMIN} what="send broadcasts">
			<Broadcasts />
		</RequireRole>
	);
}
