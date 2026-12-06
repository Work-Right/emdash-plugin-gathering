import type { StorageCollection } from "emdash";

import { addInvites } from "./invites.js";
import { isEmail } from "./messaging/email.js";
import { type Invite, queryAll, type WaitlistEntry } from "./storage.js";

/**
 * The waitlist: signed-in guests without an invite who ask in, keyed by DID.
 * Ported from buildtreat's waitlist.ts (migration 0003). Promotion adds an
 * `allow` invite by DID, so the stored handle is display only.
 */

type Coll = StorageCollection<WaitlistEntry>;

export const EMAIL_MAX = 320;

/**
 * buildtreat's email rule (db.ts EMAIL_RE), which is also the rule email
 * broadcasts use (messaging/email.ts), so every waitlist address is sendable.
 */
export function isWaitlistEmail(email: string): boolean {
	return email.length <= EMAIL_MAX && isEmail(email);
}

/** `"member"` while a `waiting` entry exists; the site shows the join form otherwise. */
export type WaitlistState = "none" | "member";

export function waitlistState(entry: WaitlistEntry | null): WaitlistState {
	return entry?.status === "waiting" ? "member" : "none";
}

const MAX_ATTEMPTS = 3;

/**
 * Add or update the guest's entry. Callers must have checked that the guest
 * holds no invite (buildtreat #84). Rejoining updates the email and keeps
 * `createdAt`. A null handle (the appview lookup failed this time) never
 * replaces a stored one (buildtreat #83). A promoted entry goes back to
 * `waiting`: the guest is uninvited again, so their invite was removed.
 *
 * A promote can land between the caller's invite check and this write. So
 * before rewriting a promoted entry, and after losing a write race, this asks
 * `isInvited` again and returns null (write nothing) if the guest is in.
 */
export async function joinWaitlist(
	coll: Coll,
	args: { did: string; handle: string | null; email: string; now: string; isInvited?: () => Promise<boolean> },
): Promise<WaitlistEntry | null> {
	for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
		const current = await coll.getVersioned(args.did);
		const existing = current?.value ?? null;
		if ((attempt > 0 || existing?.status === "promoted") && args.isInvited && (await args.isInvited())) return null;
		const entry: WaitlistEntry = {
			did: args.did,
			handle: args.handle ?? existing?.handle ?? null,
			email: args.email,
			status: "waiting",
			createdAt: existing?.createdAt ?? args.now,
			promotedAt: null,
		};
		const res = await coll.compareAndSet(args.did, current?.revision ?? null, entry);
		if (res.applied) return entry;
	}
	throw new Error("waitlist: the entry kept changing while joining");
}

/**
 * Mark a waiting entry promoted, keeping the first `promotedAt`. Used when a
 * waitlister turns out to be invited some other way (an organizer added them
 * to the allowlist directly), so the list stops showing them as waiting.
 */
export async function markPromoted(coll: Coll, did: string, now: string): Promise<void> {
	await coll.updateIf(did, { where: { status: "waiting" }, set: { status: "promoted", promotedAt: now } });
}

export async function getWaitlistEntry(coll: Coll, did: string): Promise<WaitlistEntry | null> {
	return coll.get(did);
}

/**
 * Keep the display handle current from the guest's freshly verified one
 * (buildtreat's backfillWaitlistHandle). Writes only when it changed; a lost
 * race is ignored, since the next load tries again.
 */
export async function backfillHandle(coll: Coll, did: string, handle: string): Promise<void> {
	const current = await coll.getVersioned(did);
	if (!current || current.value.handle === handle) return;
	await coll.compareAndSet(did, current.revision, { ...current.value, handle });
}

/** Everyone on the list, oldest first. */
export async function listWaitlist(coll: Coll): Promise<WaitlistEntry[]> {
	const rows = await queryAll(coll, { orderBy: { createdAt: "asc" } });
	return rows.map((r) => r.data);
}

export function waitlistCounts(entries: WaitlistEntry[]): { waiting: number; promoted: number } {
	let waiting = 0;
	for (const e of entries) if (e.status === "waiting") waiting++;
	return { waiting, promoted: entries.length - waiting };
}

/** Takes the entry off the list. Any invite the guest holds stays. */
export async function removeWaitlistEntry(coll: Coll, did: string): Promise<boolean> {
	return coll.delete(did);
}

/**
 * Let a waitlister in: an `allow` invite by DID, unless the DID already holds
 * an invite (an allow invite pinned to it, or a late pass, which also
 * admits), then the entry is marked promoted. A repeat promote keeps the
 * first `promotedAt`. Null when the DID isn't on the list.
 */
export async function promoteWaitlistEntry(
	storage: { waitlist: Coll; invites: StorageCollection<Invite> },
	did: string,
	now: string,
): Promise<{ entry: WaitlistEntry; invite: "added" | "existing" } | null> {
	const before = await storage.waitlist.get(did);
	if (!before) return null;

	const held = await storage.invites.query({ where: { did }, limit: 1 });
	let invite: "added" | "existing" = "existing";
	if (held.items.length === 0) {
		const res = await addInvites(storage.invites, "allow", [did], now);
		if (res.added.length > 0) invite = "added";
	}

	await markPromoted(storage.waitlist, did, now);
	// Removed meanwhile: the invite stands, so report what was promoted.
	const entry = (await storage.waitlist.get(did)) ?? { ...before, status: "promoted", promotedAt: before.promotedAt ?? now };
	return { entry, invite };
}
