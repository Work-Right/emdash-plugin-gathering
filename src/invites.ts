import type { StorageCollection } from "emdash";

import { isDid, normalizeHandle } from "./identity.js";
import { type Invite, type InviteKind, queryAll } from "./storage.js";

export const HANDLE_RE = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/;

/** Longest handle or DID an invite takes; the npm plugin's route refuses longer ones too. */
const ENTRY_MAX = 300;

export function inviteId(kind: InviteKind, key: string): string {
	return `${kind}:${key}`;
}

/** Pasted text → entries: one per line, commas and spaces fine. */
export function parseEntries(text: string): string[] {
	return text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

/** An invite for one pasted handle or DID, or null when it's neither. */
function toInvite(kind: InviteKind, entry: string, now: string): { key: string; invite: Invite } | null {
	if (entry.length > ENTRY_MAX) return null;
	const asDid = isDid(entry);
	const key = asDid ? entry : normalizeHandle(entry);
	if (!asDid && !HANDLE_RE.test(key)) return null;
	return { key, invite: { kind, handle: asDid ? null : key, did: asDid ? key : null, createdAt: now } };
}

/**
 * Bulk-add invites from pasted handles or DIDs. Existing rows are skipped,
 * never overwritten: an invite may already be pinned to a DID.
 */
export async function addInvites(
	coll: StorageCollection<Invite>,
	kind: InviteKind,
	entries: string[],
	now: string,
): Promise<{ added: string[]; skipped: string[] }> {
	const added: string[] = [];
	const skipped: string[] = [];
	for (const raw of entries) {
		const trimmed = raw.trim();
		if (!trimmed) continue;
		const made = toInvite(kind, trimmed, now);
		if (!made) {
			skipped.push(trimmed);
			continue;
		}
		const { key, invite } = made;
		const res = await coll.compareAndSet(inviteId(kind, key), null, invite);
		(res.applied ? added : skipped).push(key);
	}
	return { added, skipped };
}

/**
 * `addInvites` in two storage calls however many entries there are, for the
 * sandboxed build, where every call counts against Cloudflare's limit. Not
 * atomic: an invite someone else adds, and a guest uses, between the two calls
 * would lose its DID pin. The guest gets it back on their next visit.
 */
export async function addInvitesBatch(
	coll: StorageCollection<Invite>,
	kind: InviteKind,
	entries: string[],
	now: string,
): Promise<{ added: string[]; skipped: string[] }> {
	const fresh = new Map<string, { key: string; invite: Invite }>();
	const skipped: string[] = [];
	for (const raw of entries) {
		const entry = raw.trim();
		if (!entry) continue;
		const made = toInvite(kind, entry, now);
		if (!made || fresh.has(inviteId(kind, made.key))) skipped.push(made?.key ?? entry);
		else fresh.set(inviteId(kind, made.key), made);
	}
	for (const id of (await coll.getMany([...fresh.keys()])).keys()) {
		skipped.push(fresh.get(id)!.key);
		fresh.delete(id);
	}
	if (fresh.size > 0) await coll.putMany([...fresh].map(([id, { invite }]) => ({ id, data: invite })));
	return { added: [...fresh.values()].map((f) => f.key), skipped };
}

export async function removeInvite(coll: StorageCollection<Invite>, id: string): Promise<boolean> {
	return coll.delete(id);
}

export async function listInvites(
	coll: StorageCollection<Invite>,
	kind: InviteKind,
): Promise<Array<{ id: string; invite: Invite }>> {
	const rows = await queryAll(coll, { where: { kind }, orderBy: { handle: "asc" } });
	return rows.map(({ id, data }) => ({ id, invite: data }));
}

/**
 * Whether this visitor holds an invite of `kind`. A DID match wins. Else
 * a handle invite matches only the appview-verified handle, and pins the
 * visitor's DID on first use; a handle pinned to another DID never matches.
 */
export async function matchInvite(
	coll: StorageCollection<Invite>,
	kind: InviteKind,
	who: { did: string; verifiedHandle: string | null },
): Promise<boolean> {
	const byDid = await coll.query({ where: { kind, did: who.did }, limit: 1 });
	if (byDid.items.length > 0) return true;
	if (!who.verifiedHandle) return false;

	const id = inviteId(kind, normalizeHandle(who.verifiedHandle));
	const invite = await coll.get(id);
	if (!invite || invite.kind !== kind) return false;
	if (invite.did === who.did) return true;
	if (invite.did !== null) return false;

	const pinned = await coll.updateIf(id, { where: { did: null }, set: { did: who.did } });
	if (pinned.applied) return true;
	// Lost a race: someone pinned it first. It still matches if that was us.
	return (await coll.get(id))?.did === who.did;
}
