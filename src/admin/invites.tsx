/** Invites: the allowlist and late passes (ported from buildtreat's AllowlistSection). */
import { Button, InputArea } from "@cloudflare/kumo";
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
				description="Who can register. A handle invite matches the appview-verified handle and is pinned to that account's DID on first sign-in. A late pass lets one person register after the deadline."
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
		</div>
	);
}

export function InvitesPage() {
	return (
		<RequireRole min={ROLE.ADMIN} what="manage invites">
			<Invites />
		</RequireRole>
	);
}
