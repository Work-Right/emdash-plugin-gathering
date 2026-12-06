import type { KVAccess } from "emdash";

/**
 * Ids of sections and photos deleted in the editor. The buildtreat import
 * is insert-only with stable ids, so without these a re-run would bring a
 * deleted section back (and photos whose R2 objects are already gone).
 * The import skips any id listed here.
 *
 * One KV key per id (`import:deleted:<id>`), so concurrent deletes never
 * overwrite each other's entries.
 */
export const TOMBSTONE_PREFIX = "import:deleted:";

export async function tombstones(kv: Pick<KVAccess, "list">): Promise<Set<string>> {
	const entries = await kv.list(TOMBSTONE_PREFIX);
	return new Set(entries.map((e) => e.key.slice(TOMBSTONE_PREFIX.length)));
}

/** Call before deleting: a tombstone for something still there is harmless. */
export async function addTombstones(kv: Pick<KVAccess, "set">, ids: string[]): Promise<void> {
	for (const id of ids) await kv.set(`${TOMBSTONE_PREFIX}${id}`, true);
}
