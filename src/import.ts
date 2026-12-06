import type { StorageCollection } from "emdash";

import type { AnswerValue, Answers } from "./forms/types.js";
import { isDid, normalizeHandle } from "./identity.js";
import { inviteId } from "./invites.js";
import { validateBlurb } from "./site/featured.js";
import { isPhotoType } from "./site/photo-types.js";
import { ALT_MAX, capAlt } from "./site/photos.js";
import { validateSection } from "./site/sections.js";
import type { Featured, Invite, Photo, Registration, Section, WaitlistEntry } from "./storage.js";
import { isWaitlistEmail } from "./waitlist.js";

/**
 * One-time import from a buildtreat (SvelteKit + D1) deployment: rows of the
 * `allowlist`, `late_passes`, `registrations` and `waitlist` tables as JSON. Registration
 * columns map 1:1 to answer names, so the site's seed form must use these names.
 */
export interface BuildtreatExport {
	/** The plugin form these registrations answered. */
	formId: string;
	allowlist: Array<{ handle: string; did: string | null }>;
	latePasses: Array<{ handle: string; did: string | null; granted_at: string }>;
	registrations: Array<Record<string, unknown>>;
	/** `site_sections` rows (migrations 0010 + 0011). Public ones are skipped: they become EmDash content. */
	sections?: BuildtreatSection[];
	/** `site_photos` rows. Metadata only; the bytes move bucket to bucket (README). */
	photos?: BuildtreatPhoto[];
	/** `site_featured` rows. */
	featured?: BuildtreatFeatured[];
	/** `waitlist` rows (migration 0003). */
	waitlist?: BuildtreatWaitlist[];
}

export interface BuildtreatWaitlist {
	did: string;
	handle: string | null;
	email: string;
	created_at: string;
	promoted_at: string | null;
}

export interface BuildtreatSection {
	id: number;
	title: string;
	body: string;
	visibility: "public" | "invited" | "hidden";
	position: number;
	updated_at: string;
	updated_by: string;
	kind?: "section" | "update";
	published_at?: string | null;
}

export interface BuildtreatPhoto {
	id: string;
	section_id: number;
	alt: string;
	width: number;
	height: number;
	content_type: string;
	position: number;
	created_at: string;
}

export interface BuildtreatFeatured {
	did: string;
	blurb: string;
	shown: 0 | 1;
	position: number;
	updated_at: string;
}

/** Imported sections keep a stable id, so re-running the import finds them. */
export const importedSectionId = (id: number) => `bt-${id}`;
const PHOTO_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Text columns copied as answers (`""` becomes null). */
const TEXT_COLUMNS = [
	"name",
	"email",
	"phone",
	"emergency_name",
	"emergency_phone",
	"dietary_other",
	"accessibility",
	"notes",
	"travel_arrival",
	"travel_departure",
	"travel_mode",
	"travel_details",
	"support_need",
] as const;

function text(v: unknown): string | null {
	if (typeof v === "number") return String(v);
	if (typeof v !== "string") return null;
	const s = v.trim();
	return s === "" ? null : s;
}

function stringList(v: unknown): string[] | null {
	if (typeof v !== "string") return null;
	try {
		const parsed: unknown = JSON.parse(v);
		return Array.isArray(parsed) && parsed.every((x) => typeof x === "string") ? parsed : null;
	} catch {
		return null;
	}
}

function toRegistration(
	row: Record<string, unknown>,
	did: string,
	formId: string,
	notes: string[],
): Registration {
	const answers: Answers = {};
	for (const col of TEXT_COLUMNS) answers[col] = text(row[col]);

	const dietary = row.dietary === null || row.dietary === undefined ? [] : stringList(row.dietary);
	if (dietary === null) notes.push(`${did}: dietary was not a JSON array; imported as empty`);
	answers.dietary = dietary ?? [];

	const amount = typeof row.support_amount === "number" && Number.isFinite(row.support_amount) ? row.support_amount : null;
	answers.support_amount = amount;
	const contingent: AnswerValue =
		row.support_contingent === 1 || row.support_contingent === true
			? "yes"
			: row.support_contingent === 0 || row.support_contingent === false
				? "no"
				: null;
	answers.support_contingent = contingent;

	const agreements: Record<string, string> = {};
	const waiver = text(row.waiver_version);
	const coc = text(row.coc_version);
	if (waiver) agreements.waiver = waiver;
	if (coc) agreements.coc = coc;

	let status: Registration["status"];
	if (row.status === "confirmed" || row.status === "declined") {
		status = row.status;
	} else {
		status = "declined";
		notes.push(`${did}: unknown status ${JSON.stringify(row.status)} imported as declined`);
	}

	const createdAt = text(row.created_at) ?? new Date(0).toISOString();
	return {
		did,
		handle: text(row.handle) ? normalizeHandle(text(row.handle)!) : null,
		formId,
		formVersion: 1,
		status,
		answers,
		agreements,
		agreedAt: text(row.agreed_at),
		createdAt,
		updatedAt: text(row.updated_at) ?? createdAt,
	};
}

/** Insert rows whose id is free; an existing row is never overwritten. */
async function insertNew<T>(
	coll: StorageCollection<T>,
	rows: Array<{ id: string; data: T }>,
): Promise<{ added: number; kept: number }> {
	let added = 0;
	for (const { id, data } of rows) {
		if ((await coll.compareAndSet(id, null, data)).applied) added++;
	}
	return { added, kept: rows.length - added };
}

/**
 * Insert-only: a row whose id already exists is kept as is, so re-running an
 * import can't roll back a registration a guest has edited since, or unpin
 * a handle invite that matched on sign-in. Counts are rows written; `kept`
 * is how many already existed.
 */
function siteRows(input: BuildtreatExport, notes: string[], deleted: Set<string>) {
	const sections: Array<{ id: string; data: Section }> = [];
	const imported = new Set<number>();
	for (const row of input.sections ?? []) {
		if (row.visibility === "public") {
			notes.push(`skipped public section ${row.id} (public sections become EmDash content)`);
			continue;
		}
		if (deleted.has(importedSectionId(row.id))) {
			notes.push(`skipped section ${row.id}: deleted since an earlier import`);
			continue;
		}
		const checked = validateSection({
			title: row.title,
			body: row.body,
			visibility: row.visibility,
			kind: row.kind ?? "section",
			publishedAt: row.published_at ?? null,
		});
		if (!checked.ok) {
			notes.push(`skipped section ${row.id}: ${checked.error}`);
			continue;
		}
		imported.add(row.id);
		sections.push({
			id: importedSectionId(row.id),
			data: {
				...checked.value,
				position: row.position,
				createdAt: row.updated_at,
				updatedAt: row.updated_at,
				updatedBy: row.updated_by,
			},
		});
	}

	const photos: Array<{ id: string; data: Photo }> = [];
	for (const row of input.photos ?? []) {
		if (!PHOTO_ID_RE.test(row.id)) {
			notes.push(`skipped a photo with invalid id ${JSON.stringify(row.id)}`);
			continue;
		}
		if (deleted.has(row.id)) {
			notes.push(`skipped photo ${row.id}: deleted since an earlier import`);
			continue;
		}
		if (!imported.has(row.section_id)) {
			notes.push(`skipped photo ${row.id}: its section wasn't imported`);
			continue;
		}
		if (!isPhotoType(row.content_type)) {
			notes.push(`skipped photo ${row.id}: unknown type ${JSON.stringify(row.content_type)}`);
			continue;
		}
		// Same rule as photos/alt: trimmed, at most ALT_MAX characters.
		const alt = capAlt(row.alt);
		if (alt !== row.alt.trim()) notes.push(`photo ${row.id}: alt text cut to ${ALT_MAX} characters`);
		photos.push({
			id: row.id,
			data: {
				sectionId: importedSectionId(row.section_id),
				alt,
				width: row.width,
				height: row.height,
				contentType: row.content_type,
				position: row.position,
				createdAt: row.created_at,
			},
		});
	}

	const featured: Array<{ id: string; data: Featured }> = [];
	for (const row of input.featured ?? []) {
		if (!isDid(row.did)) {
			notes.push(`skipped a featured row with invalid DID ${JSON.stringify(row.did)}`);
			continue;
		}
		const blurb = validateBlurb(row.blurb);
		if (!blurb.ok) {
			notes.push(`skipped featured ${row.did}: ${blurb.error}`);
			continue;
		}
		featured.push({ id: row.did, data: { blurb: blurb.value, shown: row.shown === 1, position: row.position, updatedAt: row.updated_at } });
	}
	return { sections, photos, featured };
}

/** `promoted_at` set means promoted; the allowlist row it added comes in with `allowlist`. */
function waitlistRows(input: BuildtreatExport, notes: string[]): Array<{ id: string; data: WaitlistEntry }> {
	const out: Array<{ id: string; data: WaitlistEntry }> = [];
	for (const row of input.waitlist ?? []) {
		if (!isDid(row.did)) {
			notes.push(`skipped a waitlist row with invalid DID ${JSON.stringify(row.did)}`);
			continue;
		}
		const email = row.email.trim();
		if (!isWaitlistEmail(email)) {
			notes.push(`skipped waitlist ${row.did}: invalid email`);
			continue;
		}
		const handle = text(row.handle);
		const promotedAt = text(row.promoted_at);
		out.push({
			id: row.did,
			data: {
				did: row.did,
				handle: handle ? normalizeHandle(handle) : null,
				email,
				status: promotedAt ? "promoted" : "waiting",
				createdAt: text(row.created_at) ?? new Date(0).toISOString(),
				promotedAt,
			},
		});
	}
	return out;
}

export async function importBuildtreat(
	storage: {
		invites: StorageCollection<Invite>;
		registrations: StorageCollection<Registration>;
		sections: StorageCollection<Section>;
		photos: StorageCollection<Photo>;
		featured: StorageCollection<Featured>;
		waitlist: StorageCollection<WaitlistEntry>;
	},
	input: BuildtreatExport,
	now: string,
	/** Section and photo ids deleted in the editor since an earlier import (site/tombstones.ts). */
	deleted: Set<string> = new Set(),
): Promise<{
	invites: number;
	latePasses: number;
	registrations: number;
	sections: number;
	photos: number;
	featured: number;
	waitlist: number;
	kept: number;
	notes: string[];
}> {
	const notes: string[] = [];
	const invite = (kind: Invite["kind"], handle: string, did: string | null, createdAt: string) => {
		const h = normalizeHandle(handle);
		return { id: inviteId(kind, h), data: { kind, handle: h, did: did && isDid(did) ? did : null, createdAt } };
	};

	const allow = input.allowlist.filter((r) => r.handle.trim()).map((r) => invite("allow", r.handle, r.did, now));
	const late = input.latePasses
		.filter((r) => r.handle.trim())
		.map((r) => invite("latePass", r.handle, r.did, r.granted_at || now));

	const regs: Array<{ id: string; data: Registration }> = [];
	for (const row of input.registrations) {
		const did = typeof row.did === "string" ? row.did : "";
		if (!isDid(did)) {
			notes.push(`skipped a registration with invalid DID ${JSON.stringify(row.did)}`);
			continue;
		}
		regs.push({ id: did, data: toRegistration(row, did, input.formId, notes) });
	}

	const site = siteRows(input, notes, deleted);
	const waitlist = waitlistRows(input, notes);

	const a = await insertNew(storage.invites, allow);
	const l = await insertNew(storage.invites, late);
	const r = await insertNew(storage.registrations, regs);
	const sec = await insertNew(storage.sections, site.sections);
	const ph = await insertNew(storage.photos, site.photos);
	const f = await insertNew(storage.featured, site.featured);
	const w = await insertNew(storage.waitlist, waitlist);
	return {
		invites: a.added,
		latePasses: l.added,
		registrations: r.added,
		sections: sec.added,
		photos: ph.added,
		featured: f.added,
		waitlist: w.added,
		kept: a.kept + l.kept + r.kept + sec.kept + ph.kept + f.kept + w.kept,
		notes,
	};
}
