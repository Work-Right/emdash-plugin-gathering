import type { StorageCollection } from "emdash";

/**
 * In-memory StorageCollection mirroring the semantics EmDash documents for
 * plugin storage (packages/core/src/plugins/types.ts): copies on read and write,
 * paginated queries (default 50, max 100), revisioned conditional writes,
 * guarded updateIf, and declared unique indexes. Tests only.
 */

type QueryOptions = NonNullable<Parameters<StorageCollection["query"]>[0]>;
type Where = NonNullable<QueryOptions["where"]>;
type WhereValue = Where[string];

interface Row<T> {
	data: T;
	revision: string;
	seq: number;
}

const clone = <T>(v: T): T => structuredClone(v);

function field(data: unknown, key: string): unknown {
	return data !== null && typeof data === "object" ? (data as Record<string, unknown>)[key] : undefined;
}

function compare(a: unknown, b: unknown): number {
	if (a === b) return 0;
	if (a === undefined || a === null) return -1;
	if (b === undefined || b === null) return 1;
	return (a as number | string) < (b as number | string) ? -1 : 1;
}

function matchesValue(actual: unknown, expected: WhereValue): boolean {
	if (expected === null) return actual === null || actual === undefined;
	if (typeof expected !== "object") return actual === expected;
	if ("in" in expected) return expected.in.includes(actual as string | number);
	if ("startsWith" in expected) {
		return typeof actual === "string" && actual.startsWith(expected.startsWith);
	}
	if (actual === null || actual === undefined) return false;
	const v = actual as number | string;
	if (expected.gt !== undefined && !(v > expected.gt)) return false;
	if (expected.gte !== undefined && !(v >= expected.gte)) return false;
	if (expected.lt !== undefined && !(v < expected.lt)) return false;
	if (expected.lte !== undefined && !(v <= expected.lte)) return false;
	return true;
}

function matches(data: unknown, where: Where | undefined): boolean {
	if (!where) return true;
	return Object.entries(where).every(([k, v]) => matchesValue(field(data, k), v));
}

export function createFakeCollection<T = unknown>(
	opts: { uniqueIndexes?: string[] } = {},
): StorageCollection<T> {
	const rows = new Map<string, Row<T>>();
	let counter = 0;
	const nextRevision = () => String(++counter);

	function assertUnique(id: string, data: T): void {
		for (const key of opts.uniqueIndexes ?? []) {
			const value = field(data, key);
			if (value === undefined || value === null) continue;
			for (const [otherId, row] of rows) {
				if (otherId !== id && field(row.data, key) === value) {
					throw new Error(`UNIQUE constraint failed: ${key}`);
				}
			}
		}
	}

	function write(id: string, data: T): string {
		assertUnique(id, data);
		const revision = nextRevision();
		const existing = rows.get(id);
		rows.set(id, { data: clone(data), revision, seq: existing?.seq ?? counter });
		return revision;
	}

	function sorted(where: Where | undefined, orderBy: QueryOptions["orderBy"]) {
		const items = [...rows.entries()].filter(([, r]) => matches(r.data, where));
		const order = Object.entries(orderBy ?? {});
		items.sort(([idA, a], [idB, b]) => {
			for (const [key, dir] of order) {
				const c = compare(field(a.data, key), field(b.data, key));
				if (c !== 0) return dir === "desc" ? -c : c;
			}
			return a.seq - b.seq || idA.localeCompare(idB);
		});
		return items;
	}

	return {
		async get(id) {
			const row = rows.get(id);
			return row ? clone(row.data) : null;
		},
		async put(id, data) {
			write(id, data);
		},
		async delete(id) {
			return rows.delete(id);
		},
		async exists(id) {
			return rows.has(id);
		},
		async getVersioned(id) {
			const row = rows.get(id);
			return row ? { value: clone(row.data), revision: row.revision } : null;
		},
		async compareAndSet(id, expectedRevision, data) {
			const row = rows.get(id);
			if (expectedRevision === null ? row !== undefined : row?.revision !== expectedRevision) {
				return { applied: false };
			}
			return { applied: true, revision: write(id, data) };
		},
		async compareAndDelete(id, expectedRevision) {
			const row = rows.get(id);
			if (!row || row.revision !== expectedRevision) return { applied: false };
			rows.delete(id);
			return { applied: true };
		},
		async getMany(ids) {
			const out = new Map<string, T>();
			for (const id of ids) {
				const row = rows.get(id);
				if (row) out.set(id, clone(row.data));
			}
			return out;
		},
		async putMany(items) {
			for (const { id, data } of items) write(id, data);
		},
		async deleteMany(ids) {
			let n = 0;
			for (const id of ids) if (rows.delete(id)) n++;
			return n;
		},
		async query(options = {}) {
			const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
			const offset = options.cursor ? Number(atob(options.cursor)) : 0;
			const all = sorted(options.where as Where | undefined, options.orderBy);
			const page = all.slice(offset, offset + limit);
			const hasMore = offset + limit < all.length;
			return {
				items: page.map(([id, r]) => ({ id, data: clone(r.data) })),
				hasMore,
				...(hasMore ? { cursor: btoa(String(offset + limit)) } : {}),
			};
		},
		async count(where) {
			return sorted(where as Where | undefined, undefined).length;
		},
		async updateIf(id, args) {
			const row = rows.get(id);
			if (!row || !matches(row.data, args.where as Where)) return { applied: false };
			const next = { ...(row.data as object), ...(args.set ?? {}) } as Record<string, unknown>;
			for (const [key, delta] of Object.entries(args.delta ?? {})) {
				const d = delta as { inc?: number; dec?: number };
				const base = typeof next[key] === "number" ? (next[key] as number) : 0;
				next[key] = base + (d.inc ?? 0) - (d.dec ?? 0);
			}
			write(id, next as T);
			return { applied: true, data: clone(next as T) };
		},
	} as StorageCollection<T>;
}
