import type { StorageCollection } from "emdash";
import { PluginRouteError } from "emdash";

import { queryAll, type Section, type SectionKind, type SectionVisibility } from "../storage.js";

/**
 * Invited and hidden site sections, and dated updates (ported from
 * buildtreat's site/sections.ts onto plugin storage). Public sections are
 * EmDash content and are refused here.
 */

export const TITLE_MAX = 120;
export const BODY_MAX = 20_000;

type Coll = StorageCollection<Section>;

export type SectionInput = Pick<Section, "title" | "body" | "visibility" | "kind" | "publishedAt">;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(v: string): boolean {
	if (!DATE_RE.test(v)) return false;
	const d = new Date(`${v}T00:00:00Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function validateSection(raw: {
	title?: unknown;
	body?: unknown;
	visibility?: unknown;
	kind?: unknown;
	publishedAt?: unknown;
}): { ok: true; value: SectionInput } | { ok: false; error: string } {
	if (typeof raw.title !== "string" || typeof raw.body !== "string" || typeof raw.visibility !== "string") {
		return { ok: false, error: "Title, body and visibility are required." };
	}
	const title = raw.title.trim();
	const body = raw.body.replace(/\r\n/g, "\n").trimEnd();
	if (!title) return { ok: false, error: "Give the section a title." };
	if (title.length > TITLE_MAX) return { ok: false, error: `Titles max out at ${TITLE_MAX} characters.` };
	if (body.length > BODY_MAX) return { ok: false, error: `The body maxes out at ${BODY_MAX} characters.` };
	if (raw.visibility === "public") {
		return { ok: false, error: "Public sections belong in EmDash content, not here. Pick invited or hidden." };
	}
	if (raw.visibility !== "invited" && raw.visibility !== "hidden") return { ok: false, error: "Pick who can see this section." };
	const kind = raw.kind === undefined || raw.kind === null || raw.kind === "" ? "section" : raw.kind;
	if (kind !== "section" && kind !== "update") return { ok: false, error: "Unknown kind of entry." };
	let publishedAt: string | null = null;
	if (kind === "update") {
		if (typeof raw.publishedAt !== "string" || !isCalendarDate(raw.publishedAt)) {
			return { ok: false, error: "Pick a publish date for the update." };
		}
		publishedAt = raw.publishedAt;
	}
	return { ok: true, value: { title, body, visibility: raw.visibility as SectionVisibility, kind: kind as SectionKind, publishedAt } };
}

export interface SectionRow {
	id: string;
	section: Section;
}

const rows = (items: Array<{ id: string; data: Section }>): SectionRow[] => items.map(({ id, data }) => ({ id, section: data }));

/** Page sections in position order. */
export async function listSections(coll: Coll): Promise<SectionRow[]> {
	return rows(await queryAll(coll, { where: { kind: "section" }, orderBy: { position: "asc" } }));
}

/** Updates, newest publish date first. */
export async function listUpdates(coll: Coll): Promise<SectionRow[]> {
	return rows(await queryAll(coll, { where: { kind: "update" }, orderBy: { publishedAt: "desc" } }));
}

export async function getSection(coll: Coll, id: string): Promise<{ section: Section; revision: string } | null> {
	const v = await coll.getVersioned(id);
	return v ? { section: v.value, revision: v.revision } : null;
}

async function nextPosition(coll: Coll): Promise<number> {
	const page = await coll.query({ where: { kind: "section" }, orderBy: { position: "desc" }, limit: 1 });
	return (page.items[0]?.data.position ?? 0) + 1;
}

/**
 * Create (`id` null) or update a section. Updates must pass the revision
 * they read: stale is 409, missing is 400. A new section goes to the end of
 * the page, and so does an update turned back into a section.
 */
export async function saveSection(
	coll: Coll,
	id: string | null,
	input: SectionInput,
	by: string,
	now: string,
	expectedRevision: string | null,
): Promise<{ id: string; revision: string }> {
	if (id === null) {
		const newId = crypto.randomUUID();
		const section: Section = { ...input, position: await nextPosition(coll), createdAt: now, updatedAt: now, updatedBy: by };
		const res = await coll.compareAndSet(newId, null, section);
		if (!res.applied) throw PluginRouteError.conflict("Couldn't create the section. Try again.");
		return { id: newId, revision: res.revision };
	}
	const current = await coll.getVersioned(id);
	if (!current) throw PluginRouteError.notFound("Section not found.");
	if (expectedRevision === null) throw PluginRouteError.badRequest("Pass the revision you're editing.");
	const backToPage = current.value.kind === "update" && input.kind === "section";
	const next: Section = {
		...current.value,
		...input,
		position: backToPage ? await nextPosition(coll) : current.value.position,
		updatedAt: now,
		updatedBy: by,
	};
	const res = await coll.compareAndSet(id, expectedRevision, next);
	if (!res.applied) throw PluginRouteError.conflict("This section changed since you opened it. Reload first.");
	return { id, revision: res.revision };
}

/** Swap with the neighbour, then renumber the page 1..n. False at either end or if missing. */
export async function moveSection(coll: Coll, id: string, direction: "up" | "down", now: string): Promise<boolean> {
	const list = await listSections(coll);
	const i = list.findIndex((s) => s.id === id);
	const j = direction === "up" ? i - 1 : i + 1;
	if (i < 0 || j < 0 || j >= list.length) return false;
	const order = [...list];
	[order[i], order[j]] = [order[j]!, order[i]!];
	for (const [idx, row] of order.entries()) {
		if (row.section.position !== idx + 1) {
			await coll.updateIf(row.id, { where: {}, set: { position: idx + 1, updatedAt: now } });
		}
	}
	return true;
}

export async function deleteSectionRow(coll: Coll, id: string): Promise<boolean> {
	return coll.delete(id);
}
