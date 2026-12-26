import type { KVAccess, StorageCollection } from "emdash";

import type { Broadcast, BroadcastRecipient, Featured, Invite, Photo, Registration, Section, StoredForm, WaitlistEntry } from "../src/storage.js";
import { createFakeCollection } from "./fake-storage.js";

/** Map-backed KV covering the subset of KVAccess the plugin uses. */
export function fakeKv(): KVAccess {
	const store = new Map<string, unknown>();
	const revisions = new Map<string, string>();
	let writes = 0;
	const write = (key: string, value: unknown) => {
		store.set(key, structuredClone(value));
		revisions.set(key, `r${++writes}`);
		return revisions.get(key)!;
	};
	const revisionOf = (key: string) => (store.has(key) ? revisions.get(key)! : null);
	return {
		async getVersioned<T>(key: string) {
			return store.has(key) ? { value: structuredClone(store.get(key)) as T, revision: revisionOf(key)! } : null;
		},
		async compareAndSet(key: string, expected: string | null, value: unknown) {
			return revisionOf(key) === expected ? { applied: true as const, revision: write(key, value) } : { applied: false as const };
		},
		async compareAndDelete(key: string, expected: string) {
			return { applied: revisionOf(key) === expected && store.delete(key) };
		},
		async get<T>(key: string) {
			return (store.has(key) ? structuredClone(store.get(key)) : null) as T | null;
		},
		async set(key: string, value: unknown) {
			write(key, value);
		},
		async delete(key: string) {
			return store.delete(key);
		},
		async list(prefix = "") {
			return [...store.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) }));
		},
	};
}

export interface FakeStorage {
	invites: StorageCollection<Invite>;
	forms: StorageCollection<StoredForm>;
	registrations: StorageCollection<Registration>;
	broadcasts: StorageCollection<Broadcast>;
	broadcastRecipients: StorageCollection<BroadcastRecipient>;
	sections: StorageCollection<Section>;
	photos: StorageCollection<Photo>;
	featured: StorageCollection<Featured>;
	waitlist: StorageCollection<WaitlistEntry>;
}

export function fakeStorage(): FakeStorage {
	return {
		invites: createFakeCollection<Invite>(),
		forms: createFakeCollection<StoredForm>({ uniqueIndexes: ["slug"] }),
		registrations: createFakeCollection<Registration>(),
		broadcasts: createFakeCollection<Broadcast>(),
		broadcastRecipients: createFakeCollection<BroadcastRecipient>(),
		sections: createFakeCollection<Section>(),
		photos: createFakeCollection<Photo>(),
		featured: createFakeCollection<Featured>(),
		waitlist: createFakeCollection<WaitlistEntry>(),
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
	/** ctx.email; omitted means no `email:send` capability or no provider. */
	email?: { send(message: unknown): Promise<void> };
	/** Plugin settings by key (ctx.settings). */
	settings?: Record<string, unknown>;
	/** Handles every non-appview request (e.g. the DM sender's PDS). */
	fetch?: (url: string, init?: RequestInit) => Promise<Response>;
	/** Request URL (query string included); defaults to a fixed plugin URL. */
	url?: string;
}) {
	const handles = opts.handles ?? {};
	const settings = opts.settings ?? {};
	return {
		plugin: { id: "gathering", version: "test" },
		storage: opts.storage,
		kv: opts.kv,
		user: opts.user ?? undefined,
		input: opts.input,
		request: new Request(opts.url ?? "https://site.test/_emdash/api/plugins/gathering/test"),
		log: { debug() {}, info() {}, warn() {}, error() {} },
		email: opts.email,
		settings: {
			async get(key: string) {
				return key in settings ? settings[key] : null;
			},
		},
		http: {
			async fetch(url: string, init?: RequestInit) {
				if (new URL(url).hostname !== "public.api.bsky.app") {
					if (!opts.fetch) throw new Error(`unexpected fetch ${url}`);
					return opts.fetch(url, init);
				}
				const u = new URL(url);
				if (u.pathname.endsWith("app.bsky.actor.getProfiles")) {
					const profiles = u.searchParams.getAll("actors").filter((d) => handles[d]).map((did) => ({ did, handle: handles[did] }));
					return Response.json({ profiles });
				}
				const actor = u.searchParams.get("actor") ?? "";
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
