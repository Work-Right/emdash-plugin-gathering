import type { KVAccess } from "emdash";

/** Map-backed KV covering the subset of KVAccess the plugin uses. */
export function fakeKv(): Pick<KVAccess, "get" | "set" | "delete"> {
	const store = new Map<string, unknown>();
	return {
		async get<T>(key: string) {
			return (store.has(key) ? structuredClone(store.get(key)) : null) as T | null;
		},
		async set(key: string, value: unknown) {
			store.set(key, structuredClone(value));
		},
		async delete(key: string) {
			return store.delete(key);
		},
	};
}
