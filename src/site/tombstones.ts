import type { KVAccess } from "emdash";

/**
 * Ids of sections and photos deleted in the editor. The buildtreat import
 * is insert-only with stable ids, so without these a re-run would bring a
 * deleted section back (and photos whose R2 objects are already gone).
 * The import skips any id listed here.
 */
export const TOMBSTONES_KEY = "import:deleted";

type Kv = Pick<KVAccess, "get" | "set">;

export async function tombstones(kv: Kv): Promise<Set<string>> {
	return new Set((await kv.get<string[]>(TOMBSTONES_KEY)) ?? []);
}

export async function addTombstones(kv: Kv, ids: string[]): Promise<void> {
	if (!ids.length) return;
	const current = await tombstones(kv);
	for (const id of ids) current.add(id);
	await kv.set(TOMBSTONES_KEY, [...current]);
}
