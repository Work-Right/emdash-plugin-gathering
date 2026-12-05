import type { StorageCollection } from "emdash";

import { isDid, normalizeHandle } from "./identity.js";
import { type Invite, type InviteKind, queryAll } from "./storage.js";

export const HANDLE_RE = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/;

export function inviteId(kind: InviteKind, key: string): string {
	return `${kind}:${key}`;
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
		const asDid = isDid(trimmed);
		const key = asDid ? trimmed : normalizeHandle(trimmed);
		if (!asDid && !HANDLE_RE.test(key)) {
			skipped.push(trimmed);
			continue;
		}
		const invite: Invite = {
			kind,
			handle: asDid ? null : key,
			did: asDid ? key : null,
			createdAt: now,
		};
		const res = await coll.compareAndSet(inviteId(kind, key), null, invite);
		(res.applied ? added : skipped).push(key);
	}
	return { added, skipped };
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
