import type { PluginContext, SandboxedPlugin, SandboxedRouteContext } from "emdash/plugin";
import { expect, it } from "vitest";

import { ACTIVE_FORM_KEY } from "../../src/forms/store.js";
import type { StoredForm } from "../../src/storage.js";
import { createFakeCollection } from "../../tests/fake-storage.js";
import { fakeCtx, fakeKv, fakeStorage, visitor } from "../../tests/fixtures.js";
import { CAPS } from "../src/caps.js";
import { type PhotoChunk, photoStore } from "../src/photo-store.js";
import plugin from "../src/plugin.js";
import { collectionName } from "../src/route.js";

/**
 * Cloudflare allows a sandboxed request 30 calls out of the sandbox (storage,
 * KV, settings, HTTP, logs). The local runner doesn't enforce it, so count.
 */
const MAX_CALLS = 25;
const ALICE = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";

async function world() {
	const storage = { ...fakeStorage(), photoChunks: createFakeCollection<PhotoChunk>() };
	const kv = fakeKv();
	const form = { name: "R", slug: "r", settings: { deadline: null }, pages: [], status: "active", version: 1, createdAt: "t", updatedAt: "t" };
	await storage.forms.put("f1", form as unknown as StoredForm);
	await kv.set(ACTIVE_FORM_KEY, "f1");
	for (const kind of ["allow", "latePass"] as const) {
		await storage.invites.put(`${kind}:alice.example`, { kind, handle: "alice.example", did: null, createdAt: "t" });
	}
	return { storage, kv };
}

/** Run a route and count every call that would leave the sandbox. */
async function calls(name: string, w: Awaited<ReturnType<typeof world>>, input: unknown = {}, handles: Record<string, string> = { [ALICE]: "alice.example" }) {
	const made: string[] = [];
	const counted = <T extends object>(label: string, target: T): T =>
		new Proxy(target, {
			get(object, key) {
				const value = Reflect.get(object, key) as unknown;
				if (typeof value !== "function") return value;
				return (...args: unknown[]) => {
					made.push(`${label}.${String(key)}`);
					return (value as (...a: unknown[]) => unknown).apply(object, args);
				};
			},
		});
	const base = fakeCtx({ ...w, handles }) as unknown as Record<string, object>;
	const ctx = {
		...base,
		storage: Object.fromEntries(Object.entries(w.storage).map(([key, c]) => [collectionName(key), counted(key, c)])),
		...Object.fromEntries(["kv", "settings", "http", "log"].map((key) => [key, counted(key, base[key]!)])),
	} as unknown as PluginContext;
	const route = (plugin as SandboxedPlugin).routes![name] as { public?: boolean; handler: (r: SandboxedRouteContext, c: PluginContext) => Promise<any> };
	const user = route.public ? undefined : visitor(ALICE);
	const result = await route.handler({ input, request: { url: "https://x.test/", method: "POST", headers: {} }, user } as never, ctx);
	return { made, result };
}

it("me: invited twice by handle, on the waitlist under an old handle", async () => {
	const w = await world();
	await w.storage.waitlist.put(ALICE, { did: ALICE, handle: "old.example", email: "a@b.co", status: "waiting", createdAt: "t", promotedAt: null });
	const { made, result } = await calls("me", w);
	expect(result).toMatchObject({ ok: true, data: { invited: true, latePass: true } });
	expect(made.length, made.join(" ")).toBeLessThanOrEqual(MAX_CALLS);
});

it.each([["register", { answers: {} }], ["decline", {}]])("%s", async (name, input) => {
	const { made, result } = await calls(name, await world(), input);
	expect(result.ok).toBe(true);
	expect(made.length, made.join(" ")).toBeLessThanOrEqual(MAX_CALLS);
});

it("waitlist/join: every write loses a race", async () => {
	const w = await world();
	const uninvited = { [ALICE]: "nobody.example" };
	// Invites that match the handle but belong to someone else cost the most reads.
	for (const kind of ["allow", "latePass"] as const) {
		await w.storage.invites.put(`${kind}:nobody.example`, { kind, handle: "nobody.example", did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", createdAt: "t" });
	}
	w.storage.waitlist.compareAndSet = (async () => ({ applied: false })) as never;
	const { made } = await calls("waitlist/join", w, { email: "a@b.co" }, uninvited);
	expect(made.filter((c) => c === "waitlist.compareAndSet").length).toBeGreaterThan(1);
	expect(made.length, made.join(" ")).toBeLessThanOrEqual(MAX_CALLS);
});

it("sections: as many sections, updates and photos as a site may hold", async () => {
	const w = await world();
	const row = { title: "T", body: "B", visibility: "invited", createdAt: "t", updatedAt: "t", updatedBy: "u" } as const;
	for (let i = 0; i < CAPS.sections; i++) await w.storage.sections.put(`s${i}`, { ...row, kind: "section", publishedAt: null, position: i });
	for (let i = 0; i < CAPS.updates; i++) {
		await w.storage.sections.put(`u${i}`, { ...row, kind: "update", publishedAt: "2026-01-01", position: 0 });
	}
	for (let i = 0; i < CAPS.photos; i++) {
		await w.storage.photos.put(`p${i}`, { sectionId: `s${i % CAPS.sections}`, alt: "A", width: 1, height: 1, contentType: "image/jpeg", position: i, createdAt: "t" });
	}
	const { made, result } = await calls("sections", w);
	expect(result.data.sections).toHaveLength(CAPS.sections);
	expect(result.data.sections.flatMap((s: any) => s.photos)).toHaveLength(CAPS.photos);
	expect(made.length, made.join(" ")).toBeLessThanOrEqual(MAX_CALLS);
});

it("attendees: as many cards as a site may hold, and nothing cached", async () => {
	const w = await world();
	const handles: Record<string, string> = {};
	for (let i = 0; i < CAPS.cards; i++) {
		const did = `did:web:guest${i}.example`;
		handles[did] = `guest${i}.example`;
		await w.storage.featured.put(did, { blurb: "", shown: true, position: i, updatedAt: "t" });
		await w.storage.registrations.put(did, {
			did, handle: null, formId: "f1", formVersion: 1, status: "confirmed", answers: {}, agreements: {}, agreedAt: null, createdAt: "t", updatedAt: "t",
		});
	}
	const { made, result } = await calls("attendees", w, {}, handles);
	expect(result.data.attendees).toHaveLength(CAPS.cards);
	expect(made.length, made.join(" ")).toBeLessThanOrEqual(MAX_CALLS);
});

it("photos/file: the biggest photo, for a guest matched by handle", async () => {
	const w = await world();
	const id = "11111111-1111-4111-8111-111111111111";
	const bytes = new Uint8Array(8 * 1024 * 1024).map((_, i) => i * 7);
	await w.storage.sections.put("s1", { title: "T", body: "B", visibility: "invited", createdAt: "t", updatedAt: "t", updatedBy: "u", kind: "section", publishedAt: null, position: 1 });
	await w.storage.photos.put(id, { sectionId: "s1", alt: "A", width: 1, height: 1, contentType: "image/jpeg", position: 1, createdAt: "t" });
	await photoStore(w.storage.photoChunks).put(id, bytes);
	// Someone with no invite gets the same answer as for a photo that isn't there.
	expect((await calls("photos/file", w, { id }, { [ALICE]: "nobody.example" })).result.status).toBe(404);
	const { made, result } = await calls("photos/file", w, { id });
	expect(result.status).toBe(200);
	expect(Buffer.compare(result.body.value, bytes)).toBe(0);
	expect(made.length, made.join(" ")).toBeLessThanOrEqual(MAX_CALLS);
	await w.storage.photos.updateIf(id, { where: {}, set: { pending: true } });
	expect((await calls("photos/file", w, { id })).result.status).toBe(404);
});
