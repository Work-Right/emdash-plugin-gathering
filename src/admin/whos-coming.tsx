/** Who's coming: curate confirmed registrants' cards (ported from buildtreat's attendees console). Admin only. */
import { Button, Checkbox, Input } from "@cloudflare/kumo";
import { FloppyDisk } from "@phosphor-icons/react";
import * as React from "react";

import { call, messageOf, ROLE } from "./api.js";
import { EmptyState, ErrorBanner, Loading, MoveButtons, PageHeader, RequireRole, StatusNote } from "./ui.js";

interface Attendee {
	did: string;
	name: string | null;
	handle: string | null;
	shown: boolean;
	blurb: string;
}

/** The server's count: whitespace collapsed, then code points. */
const blurbLength = (s: string) => [...s.replace(/\s+/g, " ").trim()].length;

function Row({ a, max, index, shownCount, onChanged, onError }: { a: Attendee; max: number; index: number; shownCount: number; onChanged: (message: string) => void; onError: (message: string) => void }) {
	const [blurb, setBlurb] = React.useState(a.blurb);
	// Follow the saved blurb when it changes, but keep unsaved typing across other updates.
	React.useEffect(() => setBlurb(a.blurb), [a.blurb]);
	const who = a.name ?? a.handle ?? a.did;
	const length = blurbLength(blurb);
	const save = async (patch: { shown?: boolean; blurb?: string }, done: string) => {
		try {
			await call("featured/set", { did: a.did, ...patch });
			onChanged(done);
		} catch (e) {
			onError(messageOf(e));
		}
	};
	return (
		<li className="flex items-start gap-4 rounded-lg border p-3">
			<div className="min-w-0 flex-1 space-y-2">
				<div>
					<div className="font-medium">{who}</div>
					{a.name && a.handle ? <div className="text-kumo-subtle text-sm">{a.handle}</div> : null}
					{who !== a.did ? <div className="text-kumo-subtle font-mono text-xs">{a.did}</div> : null}
				</div>
				<Checkbox label={`Show ${who} on the site`} checked={a.shown} onCheckedChange={(shown) => void save({ shown }, shown ? `${who} is on the site.` : `${who} is hidden.`)} />
				<div className="flex items-end gap-2">
					<div className="flex-1">
						<Input label={`Blurb for ${who}`} value={blurb} placeholder="What they're building, in one line" onChange={(e) => setBlurb(e.target.value)} aria-invalid={length > max} />
					</div>
					<Button size="sm" icon={<FloppyDisk aria-hidden="true" />} aria-label={`Save blurb for ${who}`} disabled={blurb === a.blurb || length > max} onClick={() => void save({ blurb }, "Blurb saved.")}>
						Save
					</Button>
				</div>
				<p className={length > max ? "text-kumo-danger text-sm" : "text-kumo-subtle text-sm"} aria-live="polite">
					{length} / {max}
				</p>
			</div>
			{a.shown ? (
				<MoveButtons
					name={who}
					first={index === 0}
					last={index === shownCount - 1}
					onMove={(direction) =>
						void call("featured/move", { did: a.did, direction })
							.then(() => onChanged(`Moved ${who} ${direction}.`))
							.catch((e: unknown) => onError(messageOf(e)))
					}
				/>
			) : null}
		</li>
	);
}

function WhosComing() {
	const [rows, setRows] = React.useState<Attendee[] | null>(null);
	const [max, setMax] = React.useState(140);
	const [error, setError] = React.useState<string | null>(null);
	const [note, setNote] = React.useState<string | null>(null);

	const load = React.useCallback(async () => {
		try {
			const res = await call<{ attendees: Attendee[]; blurbMax: number }>("featured/list");
			setRows(res.attendees);
			setMax(res.blurbMax);
		} catch (e) {
			setError(messageOf(e, "Registrants couldn't be loaded."));
			setRows([]);
		}
	}, []);

	React.useEffect(() => {
		void load();
	}, [load]);

	if (!rows) return <Loading />;
	const shownCount = rows.filter((r) => r.shown).length;
	return (
		<div className="space-y-6">
			<PageHeader
				title="Who's coming"
				description="Pick confirmed registrants to show on the site. Each card shows the person's Bluesky profile and your blurb; someone without a verified Bluesky handle won't appear, and anyone who later declines drops off on their own."
			/>
			<ErrorBanner message={error} />
			<StatusNote message={note} />
			{rows.length === 0 ? (
				<EmptyState title="No confirmed registrants yet." />
			) : (
				<ul className="space-y-2">
					{rows.map((a, i) => (
						<Row
							key={a.did}
							a={a}
							max={max}
							index={i}
							shownCount={shownCount}
							onError={setError}
							onChanged={(m) => {
								setError(null);
								setNote(m);
								void load();
							}}
						/>
					))}
				</ul>
			)}
		</div>
	);
}

export function WhosComingPage() {
	return (
		<RequireRole min={ROLE.ADMIN} what="curate who's coming">
			<WhosComing />
		</RequireRole>
	);
}
