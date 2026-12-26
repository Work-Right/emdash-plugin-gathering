import { type BlockResponse, validateBlockResponse } from "@emdash-cms/blocks/server";
import type { PluginContext, SandboxedRouteContext } from "emdash/plugin";
import { expect } from "vitest";

import { fakeCtx, fakeKv, fakeStorage } from "../../tests/fixtures.js";
import { createFakeCollection } from "../../tests/fake-storage.js";
import { adminRoute, PAGES } from "../src/admin/route.js";
import type { PhotoChunk } from "../src/photo-store.js";
import { collectionName } from "../src/route.js";

/** The admin route called the way EmDash calls it, with every answer put through EmDash's own validator. */

/** Cloudflare allows 30 calls out of the sandbox per request. */
export const MAX_CALLS = 25;

/** EmDash's Media Library. */
class Library {
	files = new Map<string, { item: any; bytes: Uint8Array }>();
	add(id: string, bytes: Uint8Array, over: object = {}) {
		const item = { id, filename: `${id}.png`, mimeType: "image/png", size: bytes.length, createdAt: "2026-01-01T00:00:00.000Z", alt: null, ...over };
		// The signed-in link EmDash gives plugins. It never shows a plugin a file's public link.
		this.files.set(id, { bytes, item: { url: `/_emdash/api/media/asset/${id}/${item.filename}`, ...item } });
	}
	media = {
		get: async (id: string) => this.files.get(id)?.item ?? null,
		list: async ({ limit, mimeType, cursor }: { limit: number; mimeType: string; cursor?: string }) => {
			const all = [...this.files.values()].map((f) => f.item).filter((i) => i.mimeType.startsWith(mimeType));
			const from = Number(cursor ?? 0);
			const hasMore = all.length > from + limit;
			return { items: all.slice(from, from + limit), hasMore, ...(hasMore ? { cursor: String(from + limit) } : {}) };
		},
		readBytes: async (id: string, { maxBytes }: { maxBytes: number }) => {
			const file = this.files.get(id);
			if (!file) throw new Error("Media item is not ready or does not exist");
			if (file.bytes.length > maxBytes) throw new Error("too big");
			return { bytes: file.bytes.slice(), filename: file.item.filename, mimeType: file.item.mimeType, size: file.bytes.length };
		},
		delete: async (id: string) => this.files.delete(id),
	};
}

/** What one test runs against. Nothing here can reach a real mail server or Bluesky. */
class World {
	storage = { ...fakeStorage(), photoChunks: createFakeCollection<PhotoChunk>() };
	library = new Library();
	kv = fakeKv();
	/** Calls out of the sandbox made by the last request. */
	made: string[] = [];
	logged: unknown[] = [];
	settings: Record<string, unknown> = {};
	handles: Record<string, string> = {};
	/** Scheduled tasks: name → when and what. */
	tasks = new Map<string, { at: string; data: any }>();
	email: { send(message: any): Promise<void> } = { send: async () => Promise.reject(new Error("no email in this test")) };
	fetch?: (url: string, init?: RequestInit) => Promise<Response>;

	ctx(): object {
		const { storage, kv, settings, handles, email } = this;
		return {
			...(fakeCtx({ storage, kv, settings, handles, email, fetch: async (url, init) => (this.fetch ? this.fetch(url, init) : Promise.reject(new Error(`unexpected fetch ${url}`))) }) as object),
			log: { error: async (...args: unknown[]) => void this.logged.push(args) },
			media: this.library.media,
			cron: { schedule: async (name: string, opts: { schedule: string; data: unknown }) => void this.tasks.set(name, { at: opts.schedule, data: structuredClone(opts.data) }) },
		};
	}
}
export let world = new World();
export const reset = () => (world = new World());

/** A context whose storage has its sandbox names, reporting each call out of the sandbox before it's made. */
export function counting(base: Record<string, any>, made: string[], around: (call: () => unknown) => unknown = (call) => call()) {
	const counted = <T extends object>(label: string, target: T): T =>
		new Proxy(target, {
			get(object, key) {
				const value = Reflect.get(object, key) as unknown;
				if (typeof value !== "function") return value;
				return (...args: unknown[]) => {
					made.push(`${label}.${String(key)}`);
					return around(() => (value as (...a: unknown[]) => unknown).apply(object, args));
				};
			},
		});
	return {
		...base,
		storage: Object.fromEntries(Object.entries(base.storage as Record<string, object>).map(([key, c]) => [collectionName(key), counted(key, c)])),
		...Object.fromEntries(["kv", "settings", "http", "log", "email", "cron", "media"].filter((key) => base[key]).map((key) => [key, counted(key, base[key])])),
	};
}

export const as = (role: number) => ({ id: "01ADMIN", email: "a@example.com", name: null, role, createdAt: "t" });
export const ADMIN = as(50);

export async function send(input: unknown, ...who: [user?: unknown]): Promise<BlockResponse> {
	// Not a default value: `undefined` has to mean nobody is signed in.
	const user = who.length ? who[0] : ADMIN;
	world.made = [];
	const { made } = world;
	const base = world.ctx() as unknown as Record<string, object>;
	const ctx = counting(base, made) as unknown as PluginContext;
	const response = await adminRoute({ input, request: { url: "https://x.test/", method: "POST", headers: {} }, user } as unknown as SandboxedRouteContext, ctx);
	const pages = Object.keys(PAGES).filter((p) => p.startsWith("/"));
	expect(validateBlockResponse(JSON.parse(JSON.stringify(response)), { pluginPagePaths: pages, allowedImageHosts: [] }).errors).toEqual([]);
	for (const block of response.blocks) {
		// EmDash uses these as React keys: repeats leave stale buttons on screen.
		const ids = block.type === "actions" ? block.elements.map((e) => ("action_id" in e ? e.action_id : "")) : [];
		expect(new Set(ids).size, ids.join(" ")).toBe(ids.length);
	}
	expect(made.length, made.join(" ")).toBeLessThanOrEqual(MAX_CALLS);
	return response;
}

/** An organizer in front of one page: sees blocks, presses buttons, fills forms in. */
export class Screen {
	response!: BlockResponse;
	constructor(readonly page: string, readonly deliver: (input: unknown) => Promise<BlockResponse> = send) {}
	async load() {
		this.response = await this.deliver({ type: "page_load", page: this.page });
		return this;
	}
	private all(match: (o: any) => boolean): any[] {
		const found: any[] = [];
		const walk = (value: unknown) => {
			if (typeof value !== "object" || value === null) return;
			if (match(value)) found.push(value);
			Object.values(value).forEach(walk);
		};
		walk(this.response.blocks);
		return found;
	}
	get text() {
		return JSON.stringify(this.response.blocks);
	}
	get toast() {
		return this.response.toast;
	}
	get problem() {
		return this.all((o) => o.type === "banner" && o.variant === "error")[0]?.title;
	}
	get rows(): any[] {
		return this.all((o) => o.type === "table")[0]?.rows ?? [];
	}
	form(action: string) {
		const form = this.all((o) => o.type === "form" && o.submit.action_id === action)[0];
		if (!form) throw new Error(`no ${action} form on: ${this.text.slice(0, 600)}`);
		return form;
	}
	field(action: string, key: string) {
		return this.form(action).fields.find((f: any) => f.action_id === key);
	}
	buttons(): string[] {
		return this.all((o) => o.type === "button").map((o) => o.label);
	}
	has(label: string) {
		return this.all((o) => (o.type === "button" || o.type === "menu") && o.label === label).length > 0;
	}
	async press(label: string, nth = 0) {
		const b = this.all((o) => o.type === "button" && o.label === label)[nth];
		if (!b) throw new Error(`no "${label}" button on: ${this.text.slice(0, 600)}`);
		return this.act(b.action_id, b.value);
	}
	async choose(menu: string | RegExp, item: string, nth = 0) {
		const m = this.all((o) => o.type === "menu" && (typeof menu === "string" ? o.label === menu : menu.test(o.label)))[nth];
		return this.act(m.action_id, m.items.find((i: any) => i.label === item).value);
	}
	async act(action_id: string, value: unknown) {
		this.response = await this.deliver({ type: "block_action", page: this.page, action_id, value });
		return this;
	}
	/** Submit what EmDash would: the initial values, with these typed over them. */
	async submit(action: string, typed: Record<string, unknown> = {}) {
		const form = this.form(action);
		const initial = Object.fromEntries(form.fields.filter((f: any) => f.initial_value !== undefined).map((f: any) => [f.action_id, f.initial_value]));
		const values = JSON.parse(JSON.stringify({ ...initial, ...typed }));
		this.response = await this.deliver({ type: "form_submit", page: this.page, action_id: action, block_id: form.block_id, values });
		return this;
	}
}
export const on = (page: string) => new Screen(page).load();
