import type { StorageCollection } from "emdash";

/**
 * Plugin storage collections. Queries may filter and order only on these
 * indexed fields (EmDash plugin storage), at most 100 rows per page.
 */
export const STORAGE = {
	invites: { indexes: ["kind", "did", "handle"] },
	forms: { indexes: ["status", "updatedAt"], uniqueIndexes: ["slug"] },
	registrations: { indexes: ["status", "formId", "updatedAt"] },
};

export type InviteKind = "allow" | "latePass";

/** An allowlist entry or a late pass, added by handle or by DID. */
export interface Invite {
	kind: InviteKind;
	/** Normalized handle when added by handle; null when added by DID. */
	handle: string | null;
	/** Added by DID, or pinned on the first verified-handle match. */
	did: string | null;
	createdAt: string;
}

/** Collect every row of a query, following cursors (page size 100). */
export async function queryAll<T>(
	coll: StorageCollection<T>,
	options: Omit<NonNullable<Parameters<StorageCollection<T>["query"]>[0]>, "limit" | "cursor">,
): Promise<Array<{ id: string; data: T }>> {
	const out: Array<{ id: string; data: T }> = [];
	let cursor: string | undefined;
	do {
		const page = await coll.query({ ...options, limit: 100, ...(cursor ? { cursor } : {}) });
		out.push(...page.items);
		cursor = page.hasMore ? page.cursor : undefined;
	} while (cursor);
	return out;
}
