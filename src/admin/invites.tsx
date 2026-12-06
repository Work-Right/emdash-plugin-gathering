/** Invites: the allowlist and late passes (ported from buildtreat's AllowlistSection), and the waitlist (WaitlistSection). */
import { Badge, Button, InputArea } from "@cloudflare/kumo";
import { Trash } from "@phosphor-icons/react";
import * as React from "react";

import { call, messageOf, ROLE } from "./api.js";
import { EmptyState, ErrorBanner, formatDateTime, Loading, PageHeader, RequireRole, StatusNote } from "./ui.js";

type Kind = "allow" | "latePass";

interface InviteRow {
	id: string;
	invite: { kind: Kind; handle: string | null; did: string | null; createdAt: string };
}

const KINDS: Array<{ kind: Kind; label: string; add: string; empty: string }> = [
	{ kind: "allow", label: "Allowlist", add: "Add to allowlist", empty: "No one on the allowlist yet." },
	{ kind: "latePass", label: "Late passes", add: "Add late passes", empty: "No late passes yet." },
];

interface WaitlistEntry {
	did: string;
	handle: string | null;
	email: string;
	status: "waiting" | "promoted";
	createdAt: string;
	promotedAt: string | null;
}

interface WaitlistData {
	entries: WaitlistEntry[];
	counts: { waiting: number; promoted: number };
}

/** Pasted text → entries: one per line, commas and spaces fine. */
export function parseEntries(text: string): string[] {
	return text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

function Invites() {
	const [kind, setKind] = React.useState<Kind>("allow");
	const [rows, setRows] = React.useState<InviteRow[] | null>(null);
	const [paste, setPaste] = React.useState("");
	const [busy, setBusy] = React.useState(false);
	const [error, setError] = React.useState<string | null>(null);
	const [note, setNote] = React.useState<string | null>(null);
	const meta = KINDS.find((k) => k.kind === kind)!;
	// The tab on screen: a response for another tab arrives too late to show.
	const current = React.useRef<Kind>(kind);
	current.current = kind;

	const load = React.useCallback(async (k: Kind) => {
		setRows(null);
		try {
			const res = await call<{ invites: InviteRow[] }>("invites/list", { kind: k });
			if (current.current === k) setRows(res.invites);
		} catch (e) {
			if (current.current !== k) return;
			setError(messageOf(e, "Invites couldn't be loaded."));
			setRows([]);
		}
	}, []);

	React.useEffect(() => {
		void load(kind);
	}, [kind, load]);

	const add = async () => {
		const entries = parseEntries(paste);
		if (!entries.length) return;
		setBusy(true);
		setError(null);
		setNote(null);
		try {
			const res = await call<{ added: string[]; skipped: string[] }>("invites/add", { kind, entries });
			const skipped = res.skipped.length ? ` Skipped ${res.skipped.length}: ${res.skipped.join(", ")} (already listed, or not a handle or DID).` : "";
			setNote(`Added ${res.added.length}.${skipped}`);
			setPaste("");
			await load(kind);
		} catch (e) {
			setError(messageOf(e, "Couldn't add those."));
		} finally {
			setBusy(false);
		}
	};

	const remove = async (row: InviteRow) => {
		const who = row.invite.handle ?? row.invite.did ?? row.id;
		if (!window.confirm(`Remove ${who} from the ${meta.label.toLowerCase()}?`)) return;
		setError(null);
		try {
			await call("invites/remove", { id: row.id });
			setNote(`Removed ${who}.`);
			await load(kind);
		} catch (e) {
			setError(messageOf(e, "Couldn't remove that invite."));
		}
	};

	return (
		<div className="space-y-6">
			<PageHeader
				title="Invites"
				description="Who can register. A handle invite matches the appview-verified handle and is pinned to that account's DID on first sign-in. A late pass lets one person register after the deadline. The waitlist is below."
			/>
			<div className="flex gap-2" role="group" aria-label="Invite list">
				{KINDS.map((k) => (
					<Button key={k.kind} variant={k.kind === kind ? "primary" : "outline"} aria-pressed={k.kind === kind} onClick={() => setKind(k.kind)}>
						{k.label}
					</Button>
				))}
			</div>
			<ErrorBanner message={error} />
			<StatusNote message={note} />

			<div className="space-y-2">
				<InputArea
					label="Add handles or DIDs"
					description="One per line. @ optional, commas and spaces fine."
					value={paste}
					onChange={(e) => setPaste(e.target.value)}
					rows={4}
				/>
				<Button onClick={() => void add()} disabled={busy || !parseEntries(paste).length}>
					{meta.add}
				</Button>
			</div>

			{rows === null ? (
				<Loading />
			) : rows.length === 0 ? (
				<EmptyState title={meta.empty} />
			) : (
				<div className="overflow-x-auto rounded-lg border">
					<table className="w-full text-sm">
						<caption className="sr-only">{meta.label}</caption>
						<thead>
							<tr className="border-b">
								<th className="p-3 text-start font-medium">Handle</th>
								<th className="p-3 text-start font-medium">DID</th>
								<th className="p-3 text-start font-medium">Added</th>
								<th className="p-3 text-end font-medium">
									<span className="sr-only">Actions</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((row) => {
								const who = row.invite.handle ?? row.invite.did ?? row.id;
								return (
									<tr key={row.id} className="border-b">
										<td className="p-3">{row.invite.handle ?? "—"}</td>
										<td className="p-3 font-mono text-xs">{row.invite.did ?? <span className="text-kumo-subtle">Not signed in yet</span>}</td>
										<td className="p-3">{formatDateTime(row.invite.createdAt)}</td>
										<td className="p-3 text-end">
											<Button variant="ghost" shape="square" aria-label={`Remove ${who}`} onClick={() => void remove(row)}>
												<Trash aria-hidden="true" />
											</Button>
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}

			<Waitlist onPromoted={() => void load(current.current)} />
		</div>
	);
}

/**
 * Guests without an invite who asked in. Promote adds an allow invite for
 * the DID (the route skips it if they already hold one); Remove only takes
 * the entry off the list.
 */
function Waitlist({ onPromoted }: { onPromoted: () => void }) {
	const [data, setData] = React.useState<WaitlistData | null>(null);
	const [busy, setBusy] = React.useState(false);
	const [error, setError] = React.useState<string | null>(null);
	const [note, setNote] = React.useState<string | null>(null);

	/** Null on success, else the error. A failed reload keeps the rows already shown. */
	const load = React.useCallback(async (): Promise<string | null> => {
		try {
			setData(await call<WaitlistData>("waitlist/list"));
			return null;
		} catch (e) {
			setData((prev) => prev ?? { entries: [], counts: { waiting: 0, promoted: 0 } });
			return messageOf(e, "The waitlist couldn't be loaded.");
		}
	}, []);

	React.useEffect(() => {
		void load().then((failed) => {
			if (failed) setError(failed);
		});
	}, [load]);

	const act = async (run: () => Promise<string>) => {
		setBusy(true);
		setError(null);
		setNote(null);
		let message: string | null = null;
		let failed: string | null = null;
		try {
			message = await run();
		} catch (e) {
			failed = messageOf(e, "That didn't work.");
		}
		// Refresh first, so the note never sits over a stale row. The action's
		// own error wins over a failed refresh.
		const reloadFailed = await load();
		setError(failed ?? reloadFailed);
		setNote(message);
		setBusy(false);
	};

	const promote = (entry: WaitlistEntry) => {
		const who = entry.handle ?? entry.did;
		if (!window.confirm(`Promote ${who}? They'll be added to the allowlist and can register.`)) return;
		void act(async () => {
			const res = await call<{ invite: "added" | "existing" }>("waitlist/promote", { did: entry.did });
			onPromoted();
			return res.invite === "added" ? `Promoted ${who}: added to the allowlist.` : `Promoted ${who}: they already had an invite.`;
		});
	};

	const remove = (entry: WaitlistEntry) => {
		const who = entry.handle ?? entry.did;
		if (!window.confirm(`Remove ${who} from the waitlist? Any invite they hold stays.`)) return;
		void act(async () => {
			await call("waitlist/remove", { did: entry.did });
			return `Removed ${who} from the waitlist.`;
		});
	};

	return (
		<section className="space-y-3 border-t pt-6" aria-labelledby="waitlist-heading">
			<div>
				<h2 id="waitlist-heading" className="text-lg font-semibold">
					Waitlist
				</h2>
				<p className="text-kumo-subtle mt-1 text-sm">
					{data && data.entries.length > 0
						? `${data.counts.waiting} waiting · ${data.counts.promoted} promoted`
						: "Signed-in guests without an invite can ask to join from the site."}
				</p>
			</div>
			<ErrorBanner message={error} />
			<StatusNote message={note} />
			{data === null ? (
				<Loading />
			) : data.entries.length === 0 ? (
				<EmptyState title="No one on the waitlist yet." />
			) : (
				<div className="overflow-x-auto rounded-lg border">
					<table className="w-full text-sm">
						<caption className="sr-only">Waitlist</caption>
						<thead>
							<tr className="border-b">
								<th className="p-3 text-start font-medium">Handle</th>
								<th className="p-3 text-start font-medium">Email</th>
								<th className="p-3 text-start font-medium">Status</th>
								<th className="p-3 text-start font-medium">Joined</th>
								<th className="p-3 text-end font-medium">
									<span className="sr-only">Actions</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{data.entries.map((entry) => {
								const who = entry.handle ?? entry.did;
								return (
									<tr key={entry.did} className="border-b">
										<td className="p-3">{entry.handle ?? <span className="font-mono text-xs">{entry.did}</span>}</td>
										<td className="p-3">{entry.email}</td>
										<td className="p-3">
											{entry.status === "waiting" ? (
												<Badge variant="secondary">Waiting</Badge>
											) : (
												<span title={formatDateTime(entry.promotedAt)}>
													<Badge variant="success">Promoted</Badge>
												</span>
											)}
										</td>
										<td className="p-3">{formatDateTime(entry.createdAt)}</td>
										<td className="p-3">
											<div className="flex items-center justify-end gap-2">
												{entry.status === "waiting" ? (
													<Button variant="outline" aria-label={`Promote ${who}`} disabled={busy} onClick={() => promote(entry)}>
														Promote
													</Button>
												) : null}
												<Button variant="ghost" shape="square" aria-label={`Remove ${who} from the waitlist`} disabled={busy} onClick={() => remove(entry)}>
													<Trash aria-hidden="true" />
												</Button>
											</div>
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}
		</section>
	);
}

export function InvitesPage() {
	return (
		<RequireRole min={ROLE.ADMIN} what="manage invites">
			<Invites />
		</RequireRole>
	);
}
