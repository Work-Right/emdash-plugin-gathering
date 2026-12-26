import type { MediaItem } from "emdash/plugin";
import * as v from "valibot";

import { GatheringError } from "../../../src/errors.js";
import { capAlt, deletePhoto, deleteSection, movePhoto, photosFor, setPhotoAlt } from "../../../src/site/photos.js";
import { getSection, moveSection, saveSection, validateSection } from "../../../src/site/sections.js";
import type { SectionKind } from "../../../src/storage.js";
import { object } from "../../../src/validation.js";
import { CAPS } from "../caps.js";
import { type ImportContext, mediaOf, type PhotoImport, resumeImport, startImport, stopImport, unfinishedImports } from "../photo-import.js";
import { photoStore } from "../photo-store.js";
import { actions, banner, type Block, button, col, confirm, header, note, selectField, slot, table, textField } from "./blocks.js";
import { type Admin, BUSY_ROWS, EDITOR, formBlock, go, moved, moveMenu, type Page, pager, str, type View } from "./page.js";

const text = v.optional(v.string());
const state = object({
	view: v.picklist(["list", "edit", "photos", "alt", "library", "import"]),
	kind: v.picklist(["section", "update"]),
	cursor: text,
	/** The section or update that's open; none when writing a new one. */
	id: text,
	/** Its revision on screen, so a save never overwrites someone else's. */
	revision: text,
	photo: text,
	/** An image in the Media Library. */
	media: text,
});
type State = v.InferOutput<typeof state>;

const START: State = { view: "list", kind: "section" };
const NOUN = { section: "section", update: "update" } as const;
const MANY = { section: { cap: CAPS.sections, label: "sections" }, update: { cap: CAPS.updates, label: "updates" } } as const;
/** Images on one page of the library. They load at full size. */
const LIBRARY_ROWS = 12;
const RETRIED = { finished: "Import finished.", running: "Another try is still running. Look again in a moment.", stopped: "That import was stopped." } as const;
const WHO = { invited: "Invited guests", hidden: "Hidden draft" } as const;

const list = (s: State): State => ({ view: "list", kind: s.kind });
const photosOf = (s: State): State => ({ view: "photos", kind: "section", ...(s.id ? { id: s.id } : {}) });
const imports = (admin: Admin): ImportContext => admin.ctx;

async function openSection(admin: Admin, s: State) {
	const found = s.id ? await getSection(admin.storage.sections, s.id) : null;
	if (!found) throw GatheringError.notFound("That section no longer exists.");
	return found;
}

async function checkRoom(admin: Admin, kind: SectionKind) {
	const { cap, label } = MANY[kind];
	if ((await admin.storage.sections.count({ kind })) >= cap) throw GatheringError.badRequest(`A site can hold ${cap} ${label}, and yours is full. Delete one first.`);
}

async function refuseWhileImporting(admin: Admin, match: (i: PhotoImport) => boolean, then: string) {
	const found = (await unfinishedImports(imports(admin))).find(match);
	if (found) throw GatheringError.conflict(`“${found.filename}” hasn't finished importing into this section. Try it again or stop it first, then ${then}.`);
}

// ── Views ──

/** One warning per unfinished import, on every view, until its original is gone. */
function warnings(view: View<State>, unfinished: Array<PhotoImport & { mediaId: string }>): Block[] {
	const shown = unfinished.slice(0, 10);
	return [
		...shown.flatMap((i) => [
			banner(
				`“${i.filename.slice(0, 200)}” hasn't finished importing.`,
				"Its original may still be in the Media Library, where anyone with its link can open it. Guests don't see the photo yet. The plugin keeps trying on its own.",
				"alert",
			),
			actions(
				button("retry", "Try again", view.value(i.mediaId)),
				...(i.phase === "delete"
					? []
					: [button("stop", "Stop importing", view.value(i.mediaId), confirm("Stop this import?", `The copy is removed. “${i.filename.slice(0, 200)}” stays in the Media Library, where anyone with its link can open it.`, "Stop importing"))]),
			),
		]),
		...(unfinished.length > shown.length ? [banner(`${unfinished.length - shown.length} more imports haven't finished.`, undefined, "alert")] : []),
	];
}

async function listing(admin: Admin, view: View<State>): Promise<Block[]> {
	const { kind, cursor } = view.state;
	const page = await admin.storage.sections.query({
		where: { kind },
		orderBy: kind === "section" ? { position: "asc" } : { publishedAt: "desc" },
		limit: BUSY_ROWS,
		...(cursor ? { cursor } : {}),
	});
	const photos = await photosFor(admin.storage.photos, page.items.map((r) => r.id));
	const tab = (to: SectionKind, label: string) => go(view, label, { view: "list", kind: to }, to === kind ? "primary" : undefined);
	return [
		note("Sections and updates only invited guests can see, and hidden drafts only Editors and Admins can. Public pages belong in your site's regular content."),
		actions(tab("section", "Sections"), tab("update", "Updates"), go(view, `Add ${NOUN[kind]}`, { view: "edit", kind })),
		table(
			`No ${MANY[kind].label} yet.`,
			[
				col("title", "Title"),
				col("who", "Who sees it", "badge"),
				kind === "section" ? col("photos", "Photos", "number") : col("date", "Published"),
				slot("edit"),
				...(kind === "section" ? [slot("open"), slot("move")] : []),
				slot("remove"),
			],
			page.items.map(({ id, data }, i) => {
				const n = photos.get(id)?.length ?? 0;
				return {
					title: data.title,
					who: WHO[data.visibility],
					edit: go(view, "Edit", { view: "edit", kind, id }),
					remove: button("remove", "Delete", view.value(id), confirm(`Delete this ${NOUN[kind]}?`, `Delete “${data.title}”${n ? ` and its ${n} photo${n === 1 ? "" : "s"}` : ""}? This can't be undone.`, "Delete")),
					...(kind === "section"
						? {
								photos: n,
								open: go(view, "Photos", { view: "photos", kind, id }),
								...moveMenu(view, id, { up: i > 0 || !!cursor, down: i < page.items.length - 1 || page.hasMore }),
							}
						: { date: data.publishedAt ?? "" }),
				};
			}),
		),
		...pager(view, page),
	];
}

async function editor(admin: Admin, view: View<State>): Promise<Block[]> {
	const s = view.state;
	const current = s.id ? await getSection(admin.storage.sections, s.id) : null;
	// Someone deleted it while it was being edited: keep what was typed on screen.
	if (s.id && !current && !view.refused) throw GatheringError.notFound("That section no longer exists.");
	const old = current?.section;
	const noun = NOUN[s.kind];
	return [
		header(old ? `Edit “${old.title}”` : `New ${noun}`),
		actions(go(view, "Back", list(s)), ...(view.refused && current ? [go(view, "Discard my changes and reload", s)] : [])),
		formBlock(view, "save", `Save ${noun}`, [
				textField("title", "Title", old?.title),
				textField("body", "Body (Markdown: ## Heading, - item, 1. item, **bold**, _italic_, [label](https://…))", old?.body, true),
				selectField("visibility", "Who can see this", [{ label: WHO.invited, value: "invited" }, { label: "Hidden draft (Editors and Admins only)", value: "hidden" }], old?.visibility ?? "hidden"),
				selectField("kind", "Where it shows", [{ label: "Page section, in page order", value: "section" }, { label: "Update, in the posts stream by date", value: "update" }], old?.kind ?? s.kind),
				{ type: "date_input", action_id: "publishedAt", label: "Publish date (a label: updates appear as soon as they're saved)", initial_value: old?.publishedAt ?? admin.now.slice(0, 10), condition: { field: "kind", eq: "update" } },
			], { ...s, ...(current ? { revision: current.revision } : {}) }),
	];
}

async function photos(admin: Admin, view: View<State>, unfinished: PhotoImport[]): Promise<Block[]> {
	const s = view.state;
	const { section } = await openSection(admin, s);
	const page = await admin.storage.photos.query({ where: { sectionId: s.id! }, orderBy: { position: "asc" }, limit: BUSY_ROWS, ...(s.cursor ? { cursor: s.cursor } : {}) });
	return [
		header(`Photos in “${section.title}”`),
		note("Only people who can see this section can see its photos. EmDash can't show them here, so tell them apart by their alt text."),
		actions(go(view, "Back", list(s)), go(view, "Import a photo", { ...photosOf(s), view: "library" }, "primary")),
		table(
			"No photos in this section yet.",
			[
				col("alt", "Alt text"),
				col("size", "Size"),
				col("added", "Added", "relative_time"),
				col("status", "Status", "badge"),
				slot("edit"),
				slot("move"),
				slot("remove"),
			],
			page.items.map(({ id, data }, i) => {
				const busy = unfinished.some((u) => u.photoId === id);
				return {
					alt: data.alt || "—",
					size: `${data.width} × ${data.height}`,
					added: data.createdAt,
					status: busy ? "Import not finished" : data.pending ? "Import was stopped" : data.alt ? "On the site" : "Hidden until it has alt text",
					edit: go(view, "Alt text", { ...s, view: "alt", photo: id }),
					...moveMenu(view, id, { up: i > 0 || !!s.cursor, down: i < page.items.length - 1 || page.hasMore }),
					...(busy ? {} : { remove: button("removePhoto", "Delete", view.value(id), confirm("Delete this photo?", `Delete ${data.alt ? `“${data.alt}”` : "this photo"}? This can't be undone.`, "Delete")) }),
				};
			}),
		),
		...pager(view, page),
	];
}

async function altText(admin: Admin, view: View<State>): Promise<Block[]> {
	const s = view.state;
	const photo = s.photo ? await admin.storage.photos.get(s.photo) : null;
	if (!photo) throw GatheringError.notFound("That photo no longer exists.");
	return [
		header("Alt text"),
		actions(go(view, "Back", photosOf(s))),
		formBlock(view, "saveAlt", "Save alt text", [textField("alt", "Describe the photo. Without alt text it's hidden from guests.", photo.alt)]),
	];
}

const canImport = (item: MediaItem) => ["image/jpeg", "image/png", "image/webp"].includes(item.mimeType);
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.ceil(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const picture = (item: MediaItem): Block =>
	item.url.startsWith("/_emdash/") ? { type: "image", url: item.url, alt: item.alt || item.filename.slice(0, 300) } : note("EmDash can't show this image here.");

async function library(admin: Admin, view: View<State>): Promise<Block[]> {
	const s = view.state;
	const { section } = await openSection(admin, s);
	const page = await mediaOf(admin.ctx).list({ limit: LIBRARY_ROWS, mimeType: "image/", ...(s.cursor ? { cursor: s.cursor } : {}) });
	const cards = page.items.map((item): Block[] => [
		picture(item),
		note(`${item.filename.slice(0, 200)}${item.size ? ` · ${kb(item.size)}` : ""}`),
		canImport(item) ? actions(go(view, "Choose", { ...photosOf(s), view: "import", media: item.id })) : note("Only JPEG, PNG and WebP photos can be imported."),
	]);
	const rows: Block[] = [];
	// Always three columns: EmDash refuses one, and a short last row would show bigger pictures.
	for (let i = 0; i < cards.length; i += 3) rows.push({ type: "columns", columns: [0, 1, 2].map((k) => cards[i + k] ?? []) });
	return [
		header(`Import a photo into “${section.title}”`),
		note("Upload the photo in EmDash's Media Library first, then choose it here. JPEG, PNG or WebP, up to 8 MB."),
		banner("Photos in the Media Library are public.", "Anyone with a file's link can open it, signed in or not, until its import finishes. Import private photos soon after uploading them.", "alert"),
		actions(go(view, "Back", photosOf(s)), go(view, "Refresh", s)),
		...(rows.length ? rows : [note("There are no images in the Media Library.")]),
		...pager(view, page),
	];
}

async function importing(admin: Admin, view: View<State>): Promise<Block[]> {
	const s = view.state;
	const { section } = await openSection(admin, s);
	const item = s.media ? await mediaOf(admin.ctx).get(s.media) : null;
	if (!item) throw GatheringError.notFound("That image is no longer in the Media Library.");
	const name = item.filename.slice(0, 200);
	return [
		header(`Import “${name}” into “${section.title}”`),
		banner(
			`“${name}” will be deleted from the Media Library.`,
			"The plugin can't tell whether a page on your site uses this image. If one does, the image disappears from it. Until the import finishes, anyone with the original's link can open it, and copies already downloaded or cached aren't affected.",
			"alert",
		),
		// media.delete answers true even when only the library entry went (docs/upstream-emdash.md).
		note("EmDash doesn't tell the plugin if the stored file is left behind. To be sure it's gone, open the image in the Media Library first and use Copy URL, then open that link after importing: it should no longer show the photo."),
		picture(item),
		actions(go(view, "Back", { ...photosOf(s), view: "library" })),
		formBlock(view, "import", "Import and delete the original", [textField("alt", "Alt text: describe the photo. Without it, guests don't see the photo.", capAlt(item.alt ?? ""))]),
	];
}

const VIEWS = { list: listing, edit: editor, photos, alt: altText, library, import: importing };

// ── The page ──

export const contentPage: Page<State> = {
	min: EDITOR,
	what: "edit invite-only content",
	state,
	start: START,
	actions: {
		async save(admin, s, { values }) {
			const checked = validateSection({ title: values.title, body: values.body ?? "", visibility: values.visibility, kind: values.kind, publishedAt: values.publishedAt });
			if (!checked.ok) throw GatheringError.badRequest(checked.error);
			const { sections } = admin.storage;
			const { kind } = checked.value;
			// Turning one kind into the other adds to the other's count too.
			if (!s.id || (await sections.get(s.id))?.kind !== kind) await checkRoom(admin, kind);
			// Updates don't take photos, so the import could never finish.
			if (s.id && kind === "update") await refuseWhileImporting(admin, (i) => i.sectionId === s.id, "make this an update");
			await saveSection(sections, s.id ?? null, checked.value, admin.user, admin.now, s.revision ?? null);
			return { state: { view: "list", kind }, done: `Saved “${checked.value.title}”.` };
		},
		async move(admin, s, { arg }) {
			const { direction, id } = moved(arg);
			const done = s.view === "photos" ? await movePhoto(admin.storage.photos, id, direction) : await moveSection(admin.storage.sections, id, direction, admin.now);
			if (!done) throw GatheringError.conflict("That can't move any further.");
			return { done: `Moved ${direction}.` };
		},
		async remove(admin, _s, { arg }) {
			await refuseWhileImporting(admin, (i) => i.sectionId === arg, "delete the section");
			if (!(await deleteSection(admin.storage, photoStore(admin.ctx.storage.photoChunks), arg))) throw GatheringError.notFound("That was already deleted.");
			return { done: "Deleted." };
		},
		async saveAlt(admin, s, { values }) {
			if (!s.photo || !(await setPhotoAlt(admin.storage.photos, s.photo, str(values, "alt")))) throw GatheringError.notFound("That photo no longer exists.");
			return { state: photosOf(s), done: "Alt text saved." };
		},
		async removePhoto(admin, _s, { arg }) {
			await refuseWhileImporting(admin, (i) => i.photoId === arg, "delete the photo");
			if (!(await deletePhoto(admin.storage.photos, photoStore(admin.ctx.storage.photoChunks), arg))) throw GatheringError.notFound("That photo was already deleted.");
			return { done: "Photo deleted." };
		},
		async import(admin, s, { values }) {
			const item = await startImport(imports(admin), { mediaId: s.media ?? "", sectionId: s.id ?? "", alt: str(values, "alt") }, new Date(admin.now));
			return { state: photosOf(s), done: `Imported “${item.filename}” and deleted it from the Media Library.` };
		},
		async retry(admin, s, { arg }) {
			try {
				const result = await resumeImport(imports(admin), arg, new Date(admin.now));
				// The import view is about an image that's gone now.
				return { done: result ? RETRIED[result] : "That import is already over.", ...(s.view === "import" ? { state: photosOf(s) } : {}) };
			} catch (error) {
				if (error instanceof GatheringError) throw error;
				admin.ctx.log.error("photo import retry failed", { error: String(error) });
				throw new GatheringError("INTERRUPTED", "The import still couldn't finish. The plugin will try again on its own.", 500);
			}
		},
		async stop(admin, _s, { arg }) {
			await stopImport(imports(admin), arg);
			return { done: "Import stopped. The original is still in the Media Library." };
		},
	},
	async render(admin, view) {
		const unfinished = await unfinishedImports(imports(admin));
		return [header("Invite-only content"), ...warnings(view, unfinished), ...(await VIEWS[view.state.view](admin, view, unfinished))];
	},
};
