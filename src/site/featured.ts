import type { StorageCollection } from "emdash";

import type { AppviewProfile } from "../appview.js";
import { type Featured, queryAll, type Registration } from "../storage.js";
import { swapPositions } from "./order.js";

/**
 * Who's coming (ported from buildtreat's site/featured.ts): organizer-
 * curated cards for confirmed registrants. The public list is shown AND
 * still confirmed, so a later decline hides a card without touching the
 * curation. Public cards carry only the appview profile and the blurb,
 * never anything from the registration.
 */

export const BLURB_MAX = 140;

export interface FeaturedCollections {
	registrations: StorageCollection<Registration>;
	featured: StorageCollection<Featured>;
}

export function validateBlurb(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
	if (typeof raw !== "string") return { ok: false, error: "The blurb must be text." };
	const value = raw.replace(/\s+/g, " ").trim();
	if ([...value].length > BLURB_MAX) return { ok: false, error: `Blurbs max out at ${BLURB_MAX} characters.` };
	return { ok: true, value };
}

const isConfirmed = (r: Registration | null): boolean => r?.status === "confirmed";

/** A row of the curation console. `name` is registrant data: Admin routes only. */
export interface ConsoleAttendee {
	did: string;
	name: string | null;
	/** The verified handle saved with the registration: who this is when the form has no `name` field. */
	handle: string | null;
	shown: boolean;
	blurb: string;
}

/** Every confirmed registrant, shown cards first in their order, then by name or handle. */
export async function consoleAttendees(c: FeaturedCollections): Promise<ConsoleAttendee[]> {
	const regs = (await queryAll(c.registrations, { where: { status: "confirmed" } })).map((r) => r.data);
	const cards = await c.featured.getMany(regs.map((r) => r.did));
	const rows = regs.map((r) => {
		const card = cards.get(r.did);
		const name = (typeof r.answers.name === "string" && r.answers.name.trim()) || null;
		return { row: { did: r.did, name, handle: r.handle, shown: card?.shown ?? false, blurb: card?.blurb ?? "" }, position: card?.position ?? 0 };
	});
	rows.sort(
		(a, b) =>
			Number(b.row.shown) - Number(a.row.shown) ||
			(a.row.shown ? a.position - b.position : 0) ||
			(a.row.name ?? a.row.handle ?? "").localeCompare(b.row.name ?? b.row.handle ?? "") ||
			a.row.did.localeCompare(b.row.did),
	);
	return rows.map((r) => r.row);
}

async function nextPosition(featured: StorageCollection<Featured>): Promise<number> {
	const page = await featured.query({ orderBy: { position: "desc" }, limit: 1 });
	return (page.items[0]?.data.position ?? 0) + 1;
}

/**
 * Patch one person's card. Omitted fields keep their value. Creating a
 * card, or switching one on, puts it at the end of the shown order.
 */
export async function setFeatured(
	c: FeaturedCollections,
	did: string,
	patch: { shown?: boolean; blurb?: string },
	now: string,
): Promise<{ ok: true; card: Featured } | { ok: false; error: string }> {
	if (!isConfirmed(await c.registrations.get(did))) {
		return { ok: false, error: "Only confirmed registrants can appear on the site." };
	}
	let blurb: string | undefined;
	if (patch.blurb !== undefined) {
		const checked = validateBlurb(patch.blurb);
		if (!checked.ok) return checked;
		blurb = checked.value;
	}
	const existing = await c.featured.get(did);
	const shown = patch.shown ?? existing?.shown ?? false;
	const movesToEnd = !existing || (shown && !existing.shown);
	const card: Featured = {
		blurb: blurb ?? existing?.blurb ?? "",
		shown,
		position: movesToEnd ? await nextPosition(c.featured) : existing.position,
		updatedAt: now,
	};
	await c.featured.put(did, card);
	return { ok: true, card };
}

/** The public list: shown cards whose registration is still confirmed, in order. */
export async function shownAttendees(c: FeaturedCollections): Promise<Array<{ did: string; blurb: string }>> {
	const shown = await queryAll(c.featured, { where: { shown: true }, orderBy: { position: "asc" } });
	const regs = await c.registrations.getMany(shown.map((s) => s.id));
	return shown.filter((s) => isConfirmed(regs.get(s.id) ?? null)).map((s) => ({ did: s.id, blurb: s.data.blurb }));
}

/**
 * Swap with the neighbour in the public list. Cards whose registrant
 * declined since keep their place, so one that comes back never ties with another.
 */
export async function moveFeatured(c: FeaturedCollections, did: string, direction: "up" | "down"): Promise<boolean> {
	const list = await shownAttendees(c);
	const i = list.findIndex((a) => a.did === did);
	const j = direction === "up" ? i - 1 : i + 1;
	if (i < 0 || j < 0 || j >= list.length) return false;
	const all = await queryAll(c.featured, { where: { shown: true }, orderBy: { position: "asc" } });
	const ia = all.findIndex((r) => r.id === list[i]!.did);
	const ja = all.findIndex((r) => r.id === list[j]!.did);
	if (ia < 0 || ja < 0) return false;
	for (const { index, position } of swapPositions(all.map((r) => r.data.position), ia, ja)) {
		await c.featured.updateIf(all[index]!.id, { where: {}, set: { position } });
	}
	return true;
}

export interface AttendeeCard {
	did: string;
	handle: string;
	displayName: string | null;
	avatar: string | null;
	blurb: string;
}

const httpsUrl = (u: string | undefined): string | null => {
	if (!u || u.length > 1024) return null;
	try {
		return new URL(u).protocol === "https:" ? u : null;
	} catch {
		return null;
	}
};

const cleanName = (n: string | undefined): string | null => {
	const v = (n ?? "").replace(/\s+/g, " ").trim().slice(0, 64);
	return v || null;
};

/** Cards for the public list. No verified appview profile → no card (fails closed). */
export function hydrateAttendees(
	rows: Array<{ did: string; blurb: string }>,
	profiles: Record<string, AppviewProfile>,
): AttendeeCard[] {
	const out: AttendeeCard[] = [];
	for (const row of rows) {
		const p = profiles[row.did];
		if (!p) continue;
		out.push({ did: row.did, handle: p.handle, displayName: cleanName(p.displayName), avatar: httpsUrl(p.avatar), blurb: row.blurb });
	}
	return out;
}
