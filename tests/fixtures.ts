import type { KVAccess, StorageCollection } from "emdash";

import type { Invite, Registration, StoredForm } from "../src/storage.js";
import { createFakeCollection } from "./fake-storage.js";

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

export interface FakeStorage {
	invites: StorageCollection<Invite>;
	forms: StorageCollection<StoredForm>;
	registrations: StorageCollection<Registration>;
}

export function fakeStorage(): FakeStorage {
	return {
		invites: createFakeCollection<Invite>(),
		forms: createFakeCollection<StoredForm>({ uniqueIndexes: ["slug"] }),
		registrations: createFakeCollection<Registration>(),
	};
}

/** Synthetic Atmosphere email for a did:plc (see src/identity.ts). */
export function atprotoEmail(did: string): string {
	return `${did.replaceAll(":", "-")}@atproto.invalid`;
}

/**
 * A RouteContext-shaped object for calling handlers directly. `handles` maps
 * DID → appview-verified handle (served by the stubbed http.fetch).
 */
export function fakeCtx(opts: {
	storage: FakeStorage;
	kv: ReturnType<typeof fakeKv>;
	user?: { id: string; email: string; name: string | null; role: number; createdAt: string } | null;
	input?: unknown;
	handles?: Record<string, string>;
}) {
	const handles = opts.handles ?? {};
	return {
		plugin: { id: "gathering", version: "test" },
		storage: opts.storage,
		kv: opts.kv,
		user: opts.user ?? undefined,
		input: opts.input,
		request: new Request("https://site.test/_emdash/api/plugins/gathering/test"),
		log: { debug() {}, info() {}, warn() {}, error() {} },
		http: {
			async fetch(url: string) {
				const actor = new URL(url).searchParams.get("actor") ?? "";
				const handle = handles[actor];
				return handle
					? Response.json({ did: actor, handle })
					: new Response("{}", { status: 400 });
			},
		},
	} as never;
}

export function visitor(did: string, role = 10) {
	return { id: `u-${did}`, email: atprotoEmail(did), name: null, role, createdAt: "t0" };
}
