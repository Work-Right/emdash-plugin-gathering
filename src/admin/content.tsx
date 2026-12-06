/**
 * Invite-only content: sections, dated updates and their photos (ported
 * from buildtreat's SectionList, SectionEditor and PhotoManager). Editors
 * and Admins (`content:edit_any`). Public pages are ordinary EmDash
 * content; this is only what invited guests see, and hidden drafts.
 */
import { Badge, Button, Input, InputArea, Select } from "@cloudflare/kumo";
import { PencilSimple, Plus, Trash } from "@phosphor-icons/react";
import * as React from "react";

import { ApiError, call, messageOf, ROLE } from "./api.js";
import { PhotoManager, type PhotoView } from "./photos.js";
import { EmptyState, ErrorBanner, Loading, MoveButtons, PageHeader, RequireRole, StatusNote } from "./ui.js";

type Visibility = "invited" | "hidden";
type Kind = "section" | "update";

interface SectionView {
	id: string;
	title: string;
	body: string;
	kind: Kind;
	publishedAt: string | null;
	visibility: Visibility;
	position: number;
	revision: string | null;
	photos: PhotoView[];
}

interface Listing {
	sections: SectionView[];
	updates: SectionView[];
}

const VISIBILITY_LABEL: Record<Visibility, string> = { invited: "Invited guests", hidden: "Hidden draft" };

/** Today in the editor's own time zone, as YYYY-MM-DD. */
function today(): string {
	const d = new Date();
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const textOf = (s: SectionView) => JSON.stringify([s.title, s.body, s.visibility, s.kind, s.publishedAt]);

function Editor({
	sectionId,
	section,
	kind,
	onDone,
	onConflictReload,
}: {
	/** The section being edited (null for a new one). Kept even if it vanishes from the list. */
	sectionId: string | null;
	section: SectionView | null;
	kind: Kind;
	onDone: (message: string | null) => void;
	onConflictReload: () => void;
}) {
	// Opened on an existing section that's no longer there (deleted elsewhere): never save it as a new one.
	const gone = sectionId !== null && section === null;
	const [title, setTitle] = React.useState(section?.title ?? "");
	const [body, setBody] = React.useState(section?.body ?? "");
	const [visibility, setVisibility] = React.useState<Visibility>(section?.visibility ?? "hidden");
	const [entryKind, setEntryKind] = React.useState<Kind>(section?.kind ?? kind);
	const [publishedAt, setPublishedAt] = React.useState(section?.publishedAt ?? today());
	const [error, setError] = React.useState<string | null>(null);
	const [conflict, setConflict] = React.useState(false);
	const [saving, setSaving] = React.useState(false);
	// The revision this draft is based on. A refetch after a move (which only
	// renumbers) brings a new revision with the same text: adopt it so the
	// draft survives. If the text changed elsewhere, keep the old one and let
	// the save come back 409.
	const base = React.useRef(section ? { revision: section.revision, text: textOf(section) } : null);
	React.useEffect(() => {
		if (section && base.current && section.revision !== base.current.revision && textOf(section) === base.current.text) {
			base.current = { revision: section.revision, text: base.current.text };
		}
	}, [section]);

	const save = async () => {
		setSaving(true);
		setError(null);
		try {
			await call("sections/save", {
				id: sectionId,
				revision: base.current?.revision ?? null,
				title,
				body,
				visibility,
				kind: entryKind,
				publishedAt: entryKind === "update" ? publishedAt : null,
			});
			onDone(`Saved “${title.trim()}”.`);
		} catch (e) {
			if (e instanceof ApiError && e.status === 409) setConflict(true);
			setError(messageOf(e, "Couldn't save."));
		} finally {
			setSaving(false);
		}
	};

	const noun = entryKind === "update" ? "update" : "section";
	if (gone) {
		return (
			<section className="space-y-4 rounded-lg border p-4" aria-label="Section no longer exists">
				<ErrorBanner message="This section was deleted elsewhere, so it can't be saved. Copy anything you need, then close." />
				<Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
				<InputArea label="Body" rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
				<div className="flex gap-2">
					<Button disabled>{`Save ${noun}`}</Button>
					<Button variant="outline" onClick={() => onDone(null)}>
						Close
					</Button>
				</div>
			</section>
		);
	}
	return (
		<section className="space-y-4 rounded-lg border p-4" aria-label={section ? `Edit ${section.title}` : `New ${noun}`}>
			<h2 className="text-lg font-semibold">{section ? `Edit ${section.title}` : `New ${noun}`}</h2>
			<ErrorBanner
				message={error}
				action={
					conflict ? (
						<Button size="sm" onClick={onConflictReload}>
							Reload the latest
						</Button>
					) : undefined
				}
			/>
			<Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
			<InputArea
				label="Body"
				rows={10}
				value={body}
				onChange={(e) => setBody(e.target.value)}
				description="Markdown: ## Heading, - item, 1. item, **bold**, _italic_, [label](https://…)."
			/>
			{!body.trim() ? <p className="text-kumo-subtle text-sm">The body is empty, so only the title will show.</p> : null}
			<div className="grid grid-cols-2 gap-4">
				<Select
					label="Who can see this"
					hideLabel={false}
					value={visibility}
					onValueChange={(v) => setVisibility(v === "invited" ? "invited" : "hidden")}
					items={[
						{ label: "Invited guests", value: "invited" },
						{ label: "Hidden draft (Editors and Admins only)", value: "hidden" },
					]}
				/>
				<Select
					label="Where it shows"
					hideLabel={false}
					value={entryKind}
					onValueChange={(v) => setEntryKind(v === "update" ? "update" : "section")}
					items={[
						{ label: "Page section, in page order", value: "section" },
						{ label: "Update, in the posts stream by date", value: "update" },
					]}
				/>
				{entryKind === "update" ? (
					<Input label="Publish date" type="date" value={publishedAt} onChange={(e) => setPublishedAt(e.target.value)} description="The date is a label: updates appear as soon as they're saved." />
				) : null}
			</div>
			<p className="text-kumo-subtle text-sm">Public sections belong in your site's regular content, not here.</p>
			<div className="flex gap-2">
				<Button onClick={() => void save()} disabled={saving || !title.trim()}>
					{`Save ${noun}`}
				</Button>
				<Button variant="outline" onClick={() => onDone(null)}>
					Cancel
				</Button>
			</div>
		</section>
	);
}

function Content() {
	const [list, setList] = React.useState<Listing | null>(null);
	const [editing, setEditing] = React.useState<{ id: string | null; kind: Kind } | null>(null);
	const [error, setError] = React.useState<string | null>(null);
	const [note, setNote] = React.useState<string | null>(null);

	const load = React.useCallback(async () => {
		try {
			setList(await call<Listing>("sections/list"));
		} catch (e) {
			setError(messageOf(e, "Content couldn't be loaded."));
			setList({ sections: [], updates: [] });
		}
	}, []);

	React.useEffect(() => {
		void load();
	}, [load]);

	const act = async (fn: () => Promise<unknown>, done: string) => {
		setError(null);
		try {
			await fn();
			setNote(done);
			await load();
		} catch (e) {
			setError(messageOf(e));
		}
	};

	const remove = (s: SectionView) => {
		const photos = s.photos.length ? ` and its ${s.photos.length} photo${s.photos.length === 1 ? "" : "s"}` : "";
		if (!window.confirm(`Delete “${s.title}”${photos}? This can't be undone.`)) return;
		if (editing?.id === s.id) setEditing(null);
		void act(() => call("sections/delete", { id: s.id }), `Deleted “${s.title}”.`);
	};

	if (!list) return <Loading />;
	const current = editing?.id ? ([...list.sections, ...list.updates].find((s) => s.id === editing.id) ?? null) : null;

	const row = (s: SectionView, i: number, all: SectionView[], movable: boolean) => (
		<li key={s.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
			<div className="min-w-0">
				<div className="font-medium">{s.title}</div>
				<div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
					<Badge variant={s.visibility === "invited" ? "success" : "secondary"}>{VISIBILITY_LABEL[s.visibility]}</Badge>
					{s.kind === "update" ? <span className="text-kumo-subtle">Published {s.publishedAt}</span> : null}
					{s.photos.length ? <span className="text-kumo-subtle">{s.photos.length} photo{s.photos.length === 1 ? "" : "s"}</span> : null}
				</div>
			</div>
			<div className="flex items-center gap-1">
				{movable ? <MoveButtons name={s.title} first={i === 0} last={i === all.length - 1} onMove={(direction) => void act(() => call("sections/move", { id: s.id, direction }), `Moved “${s.title}” ${direction}.`)} /> : null}
				<Button variant="ghost" shape="square" aria-label={`Edit ${s.title}`} onClick={() => setEditing({ id: s.id, kind: s.kind })}>
					<PencilSimple aria-hidden="true" />
				</Button>
				<Button variant="ghost" shape="square" aria-label={`Delete ${s.title}`} onClick={() => remove(s)}>
					<Trash aria-hidden="true" />
				</Button>
			</div>
		</li>
	);

	return (
		<div className="space-y-6">
			<PageHeader title="Invite-only content" description="Sections and updates only invited guests can see, and hidden drafts. Photos live in private storage and show only to people who can see their section." />
			<ErrorBanner message={error} />
			<StatusNote message={note} />

			{editing ? (
				<div className="space-y-4">
					<Editor
						key={editing.id ?? `new-${editing.kind}`}
						sectionId={editing.id}
						section={current}
						kind={editing.kind}
						onConflictReload={() => {
							// Reopen the editor on the latest copy (drops the draft, as the banner says).
							const id = editing.id;
							setEditing(null);
							setError(null);
							void load().then(() => id && setEditing({ id, kind: editing.kind }));
						}}
						onDone={(m) => {
							setEditing(null);
							if (m) {
								setNote(m);
								void load();
							}
						}}
					/>
					{current && current.kind === "section" ? <PhotoManager sectionId={current.id} photos={current.photos} onChanged={() => void load()} /> : null}
				</div>
			) : null}

			<section className="space-y-3" aria-labelledby="sections-heading">
				<div className="flex items-center justify-between">
					<h2 id="sections-heading" className="text-lg font-semibold">
						Sections
					</h2>
					<Button variant="outline" icon={<Plus aria-hidden="true" />} onClick={() => setEditing({ id: null, kind: "section" })}>
						Add section
					</Button>
				</div>
				{list.sections.length ? <ul className="space-y-2">{list.sections.map((s, i, all) => row(s, i, all, true))}</ul> : <EmptyState title="No sections yet." />}
			</section>

			<section className="space-y-3" aria-labelledby="updates-heading">
				<div className="flex items-center justify-between">
					<h2 id="updates-heading" className="text-lg font-semibold">
						Updates · newest first
					</h2>
					<Button variant="outline" icon={<Plus aria-hidden="true" />} onClick={() => setEditing({ id: null, kind: "update" })}>
						Add update
					</Button>
				</div>
				{list.updates.length ? <ul className="space-y-2">{list.updates.map((s, i, all) => row(s, i, all, false))}</ul> : <EmptyState title="No updates yet." description="They show in the posts stream, newest first." />}
			</section>
		</div>
	);
}

export function ContentPage() {
	return (
		<RequireRole min={ROLE.EDITOR} what="edit invite-only content">
			<Content />
		</RequireRole>
	);
}
