import { type BlockResponse, validateBlockResponse } from "@emdash-cms/blocks/server";
import type { PluginContext, SandboxedRouteContext } from "emdash/plugin";
import { beforeEach, describe, expect, it } from "vitest";

import { ACTIVE_FORM_KEY } from "../../src/forms/store.js";
import type { FormField } from "../../src/forms/types.js";
import type { Registration, StoredForm } from "../../src/storage.js";
import { fakeCtx, fakeKv, fakeStorage } from "../../tests/fixtures.js";
import { answerParts } from "../src/admin/registrations.js";
import { adminRoute, PAGES } from "../src/admin/route.js";
import { collectionName } from "../src/route.js";

/** The admin route called the way EmDash calls it, with every answer put through EmDash's own validator. */

const ALICE = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
/** Cloudflare allows 30 calls out of the sandbox per request. */
const MAX_CALLS = 25;

let storage: ReturnType<typeof fakeStorage>;
let kv: ReturnType<typeof fakeKv>;
let made: string[];
let logged: unknown[];

beforeEach(() => {
	storage = fakeStorage();
	kv = fakeKv();
	logged = [];
});

function counted<T extends object>(label: string, target: T): T {
	return new Proxy(target, {
		get(object, key) {
			const value = Reflect.get(object, key) as unknown;
			if (typeof value !== "function") return value;
			return (...args: unknown[]) => {
				made.push(`${label}.${String(key)}`);
				return (value as (...a: unknown[]) => unknown).apply(object, args);
			};
		},
	});
}

const as = (role: number) => ({ id: "01ADMIN", email: "a@example.com", name: null, role, createdAt: "t" });
const ADMIN = as(50);

async function send(input: unknown, ...who: [user?: unknown]): Promise<BlockResponse> {
	// Not a default value: `undefined` has to mean nobody is signed in.
	const user = who.length ? who[0] : ADMIN;
	made = [];
	const base = fakeCtx({ storage, kv }) as unknown as Record<string, object>;
	const ctx = {
		...base,
		storage: Object.fromEntries(Object.entries(storage).map(([key, c]) => [collectionName(key), counted(key, c)])),
		kv: counted("kv", kv),
		log: { error: (...args: unknown[]) => void logged.push(args) },
	} as unknown as PluginContext;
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
class Screen {
	response!: BlockResponse;
	constructor(readonly page: string) {}
	async load() {
		this.response = await send({ type: "page_load", page: this.page });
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
		this.response = await send({ type: "block_action", page: this.page, action_id, value });
		return this;
	}
	/** Submit what EmDash would: the initial values, with these typed over them. */
	async submit(action: string, typed: Record<string, unknown> = {}) {
		const form = this.form(action);
		const initial = Object.fromEntries(form.fields.filter((f: any) => f.initial_value !== undefined).map((f: any) => [f.action_id, f.initial_value]));
		const values = JSON.parse(JSON.stringify({ ...initial, ...typed }));
		this.response = await send({ type: "form_submit", page: this.page, action_id: action, block_id: form.block_id, values });
		return this;
	}
}
const on = (page: string) => new Screen(page).load();

const question = (over: Partial<FormField> & Pick<FormField, "name" | "type">): FormField => ({ id: `id-${over.name}`, label: over.name, required: false, width: "full", ...over });
const storedForm = (fields: FormField[], over: Partial<StoredForm> = {}): StoredForm => ({
	name: "Registration",
	slug: "registration",
	settings: { deadline: null, submitLabel: "I'm in", declineLabel: "No", confirmationMessage: "" },
	pages: [{ fields }],
	status: "active",
	version: 1,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
	...over,
});
const registration = (did: string, over: Partial<Registration> = {}): Registration => ({
	did,
	handle: null,
	formId: "f1",
	formVersion: 1,
	status: "confirmed",
	answers: {},
	agreements: {},
	agreedAt: null,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
	...over,
});
async function activeForm(fields: FormField[], over: Partial<StoredForm> = {}) {
	await storage.forms.put("f1", storedForm(fields, over));
	await kv.set(ACTIVE_FORM_KEY, "f1");
}
const theForm = async () => (await storage.forms.get("f1"))!;
const names = async () => (await theForm()).pages.map((p) => p.fields.map((f) => f.name));

describe("access", () => {
	it("refuses everyone below Admin on every page and action, before touching storage", async () => {
		await activeForm([question({ name: "name", type: "text" })]);
		await storage.registrations.put(ALICE, registration(ALICE, { answers: { name: "Secret Alice" } }));
		for (const [page, { actions: own, start }] of Object.entries(PAGES)) {
			const carried = JSON.stringify({ s: start, a: ALICE, f: "x" });
			const tries: unknown[] = [{ type: "page_load", page }];
			for (const action_id of ["go", ...Object.keys(own)]) {
				tries.push({ type: "block_action", page, action_id, value: carried }, { type: "form_submit", page, action_id, block_id: carried, values: {} });
			}
			for (const user of [undefined, null, as(10), as(40), { ...ADMIN, role: "50" }, { ...ADMIN, role: undefined }]) {
				for (const input of tries) {
					const response = await send(input, user);
					expect(response.blocks, JSON.stringify(input)).toEqual([{ type: "banner", variant: "alert", title: expect.stringMatching(/^Only Admins can /) }]);
					expect(made).toEqual([]);
				}
			}
		}
	});

	it("refuses unknown pages and malformed requests, even for Admins", async () => {
		for (const input of [{ type: "page_load", page: "/broadcasts" }, { type: "page_load", page: "constructor" }, { type: "nope", page: "/invites" }, { type: "page_load" }, null, "x", []]) {
			expect((await send(input)).blocks).toEqual([{ type: "banner", variant: "error", title: "There's no such page." }]);
			expect(made).toEqual([]);
		}
	});

	it("refuses unknown actions and state it didn't write", async () => {
		const good = JSON.stringify({ s: { list: "allow" }, a: "" });
		for (const [action_id, value] of [["constructor", good], ["nope", good], ["remove", "{"], ["remove", undefined], ["remove", 7], ["remove", JSON.stringify({ s: { list: "all" } })]] as const) {
			const screen = await (await on("/invites")).act(action_id, value);
			expect(screen.problem).toMatch(/out of date, so nothing was changed/);
		}
	});
});

describe("invites", () => {
	it("adds pasted handles and DIDs, and says what it skipped", async () => {
		await storage.invites.put("allow:held.example", { kind: "allow", handle: "held.example", did: BOB, createdAt: "t0" });
		const s = await (await on("/invites")).submit("add", { entries: `@Alice.Example, held.example\n${ALICE}\nnope alice.example` });
		expect(s.toast).toEqual({ type: "success", message: "Added 2. Skipped 3 (already listed, or not a handle or DID): nope, alice.example, held.example" });
		// Already pinned to Bob, and still so.
		expect((await storage.invites.get("allow:held.example"))!.did).toBe(BOB);
		expect(s.rows.map((r) => r.handle).sort()).toEqual(["alice.example", "held.example", "—"]);
	});

	it("adds 200 at once within the call limit, and refuses 201 without adding any", async () => {
		const many = (n: number) => Array.from({ length: n }, (_, i) => `guest${i}.example`).join("\n");
		const s = await on("/invites");
		await s.submit("add", { entries: many(201) });
		expect(s.problem).toMatch(/at most 200 at a time. That was 201/);
		expect(await storage.invites.count()).toBe(0);
		await s.submit("add", { entries: many(200) });
		expect(s.toast?.message).toBe("Added 200.");
		expect(await storage.invites.count()).toBe(200);
	});

	it("skips an entry too long to show", async () => {
		const s = await (await on("/invites")).submit("add", { entries: `${"x".repeat(70_000)}.com ok.example` });
		expect(s.toast?.message).toMatch(/^Added 1\. Skipped 1/);
		expect(s.rows.map((r) => r.handle)).toEqual(["ok.example"]);
	});

	it("keeps what was typed after a refusal, and clears the box after a save", async () => {
		const s = await on("/invites");
		const before = s.form("add").block_id;
		await s.submit("add", { entries: " " });
		expect(s.problem).toBe("Enter at least one handle or DID.");
		expect(s.form("add").block_id).toBe(before);
		await s.submit("add", { entries: "a.example" });
		expect(s.form("add").block_id).not.toBe(before);
	});

	it("pages through a long list, and removes from the page on screen", async () => {
		for (let i = 0; i < 120; i++) await storage.invites.put(`latePass:g${String(i).padStart(3, "0")}.example`, { kind: "latePass", handle: `g${String(i).padStart(3, "0")}.example`, did: null, createdAt: "t" });
		const s = await (await on("/invites")).press("Late passes");
		const seen = s.rows.map((r) => r.handle);
		await s.press("Next page");
		seen.push(...s.rows.map((r) => r.handle));
		await s.press("Remove");
		expect(s.toast?.message).toBe("Invite removed.");
		expect(s.rows[0].handle).toBe("g051.example");
		await s.press("Next page");
		expect(s.has("Next page")).toBe(false);
		seen.push(...s.rows.map((r) => r.handle));
		expect(new Set(seen).size).toBe(119);
	});

	it("promotes from the waitlist and takes people off it", async () => {
		for (const [did, handle] of [[ALICE, "alice.example"], [BOB, null]] as const) {
			await storage.waitlist.put(did, { did, handle, email: "g@example.com", status: "waiting", createdAt: "t", promotedAt: null });
		}
		const s = await (await on("/invites")).press("Waitlist");
		expect(s.text).toContain("2 waiting · 0 promoted");
		await s.act("promote", s.rows.find((r) => r.who === "alice.example").promote.value);
		expect(s.toast?.message).toBe("Promoted alice.example: added to the allowlist.");
		expect(await storage.invites.get(`allow:${ALICE}`)).toMatchObject({ did: ALICE });
		expect(s.rows.find((r) => r.who === "alice.example")).toMatchObject({ status: "Promoted" });
		await s.act("unlist", s.rows.find((r) => r.who === BOB).remove.value);
		expect(await storage.waitlist.get(BOB)).toBeNull();
	});
});

describe("registrations", () => {
	const fields = [
		question({ name: "name", type: "text", label: "Your name", required: true }),
		question({ name: "nights", type: "number", label: "Nights" }),
		question({ name: "diet", type: "checkbox-group", label: "Diet", options: [{ label: "Vegan", value: "vegan" }, { label: "Halal", value: "halal" }] }),
		question({ name: "ride", type: "select", label: "Ride", options: [{ label: "Car", value: "car" }] }),
		question({ name: "waiver", type: "agreement", label: "Waiver", agreement: { title: "W", body: "B", version: "2" } }),
	];

	it("says what to do when there's no form", async () => {
		expect((await on("/registrations")).text).toContain("No registration form yet.");
		expect((await on("widget:registrations")).text).toContain("No registration form is active.");
	});

	it("shows counts, and edits answers without touching the rest", async () => {
		await activeForm(fields);
		await storage.registrations.put(ALICE, registration(ALICE, { handle: "alice.example", answers: { name: "Al", nights: 3, diet: ["vegan"], ride: "bus" }, agreements: { waiver: "1" }, agreedAt: "t9" }));
		await storage.registrations.put(BOB, registration(BOB, { status: "declined" }));
		const s = await on("/registrations");
		expect(s.text).toContain('{"label":"Confirmed","value":1},{"label":"Declined","value":1}');
		expect((await on("widget:registrations")).text).toContain('{"label":"Confirmed","value":1}');

		await s.act("edit", s.rows.find((r) => r.who === "alice.example").edit.value);
		expect(s.text).toContain("Accepted version 1 (current is 2)");
		// An answer whose option is gone is still shown.
		expect(s.field("save", "a:ride")).toMatchObject({ initial_value: "bus" });
		const id = s.form("save").block_id;
		await s.submit("save", { "a:name": "", "a:diet": ["halal"], "a:ride": "" });
		expect(s.problem).toBe("Your name: Required.");
		expect(s.form("save").block_id).toBe(id);
		expect(s.field("save", "a:diet").initial_value).toEqual(["halal"]);

		// A cleared number input sends no value at all.
		await s.submit("save", { "a:name": "Alice", "a:nights": undefined, "a:diet": ["halal"], "a:ride": "" });
		expect(s.toast?.message).toBe("Saved alice.example.");
		expect(await storage.registrations.get(ALICE)).toMatchObject({
			status: "confirmed",
			answers: { name: "Alice", nights: null, diet: ["halal"], ride: null },
			agreements: { waiver: "1" },
			agreedAt: "t9",
		});
	});

	it.each([
		["long answers", 100],
		["long dropdowns", 1],
	])("splits a form with too many %s for one page, and each part saves only its own answers", async (_what, every) => {
		const isSelect = (i: number) => i < 199 && i % every === 0;
		const options = Array.from({ length: 100 }, (_, i) => ({ label: `Option ${i}`, value: `o${i}` }));
		const big = Array.from({ length: 200 }, (_, i) => question({ name: `q${i}`, type: isSelect(i) ? "select" : "textarea", ...(isSelect(i) ? { options } : {}) }));
		await activeForm(big);
		const long = "語".repeat(2000);
		await storage.registrations.put(ALICE, registration(ALICE, { answers: Object.fromEntries(big.map((q) => [q.name, q.type === "select" ? "o1" : long])) }));
		const parts = answerParts(await theForm());
		expect(parts.flat()).toHaveLength(200);
		const s = await (await on("/registrations")).press("Edit");
		for (let i = 1; i < parts.length; i++) await s.press("Next part");
		expect(s.has("Next part")).toBe(false);
		await s.submit("save", { "a:q199": "short" });
		expect(s.toast?.type).toBe("success");
		const { answers } = (await storage.registrations.get(ALICE))!;
		expect([answers.q0, answers.q1, answers.q199]).toEqual(["o1", isSelect(1) ? "o1" : long, "short"]);
	});

	it("still opens registrations whose questions changed since, and loses nothing it can convert", async () => {
		const options = [{ label: "Vegan", value: "vegan" }];
		await activeForm([
			question({ name: "diet", type: "checkbox-group", options }),
			question({ name: "nights", type: "number" }),
			question({ name: "beds", type: "number", label: "Beds" }),
			question({ name: "food", type: "checkbox-group", options }),
			question({ name: "day", type: "date", label: "Day" }),
		]);
		await storage.registrations.put(ALICE, registration(ALICE, { answers: { diet: ["vegan", "halal"], nights: "3", beds: "two", food: "vegan", day: "Friday" } }));
		const s = await (await on("/registrations")).press("Edit");
		expect(s.field("save", "a:diet")).toMatchObject({ label: "diet (no longer options: halal)", initial_value: ["vegan"] });
		expect(s.field("save", "a:beds").label).toBe("Beds (was “two”)");
		expect(s.field("save", "a:day").label).toBe("Day (was “Friday”)");
		await s.submit("save");
		expect((await storage.registrations.get(ALICE))!.answers).toEqual({ diet: ["vegan"], nights: 3, beds: null, food: ["vegan"], day: null });
	});

	it("saves one part while other parts still have problems, and says which", async () => {
		const filler = Array.from({ length: 40 }, (_, i) => question({ name: `f${i}`, type: "textarea" }));
		await activeForm([
			question({ name: "travel", type: "text", label: "Travel" }),
			question({ name: "phone", type: "text", label: "Phone", required: true }),
			...filler,
			question({ name: "flight", type: "text", label: "Flight", required: true, condition: { field: "travel", op: "eq", value: "Fly" } }),
			question({ name: "city", type: "text", label: "City", required: true }),
			question({ name: "beds", type: "number", label: "Beds" }),
		]);
		await storage.registrations.put(ALICE, registration(ALICE, { answers: { beds: "two" } }));
		const s = await (await on("/registrations")).press("Edit");
		// The question a save could hide is in the other part, so the warning has to be here too.
		expect(s.text).toContain("are dropped when you save");
		await s.submit("save", { "a:travel": "Fly" });
		expect(s.problem).toBe("Phone: Required.");
		await s.submit("save", { "a:travel": "Fly", "a:phone": "1" });
		expect(s.toast?.message).toBe(`Saved ${ALICE}. Still to fix in other parts: Beds, Flight, City`);
		// Answers in a part that wasn't on screen stay exactly as they were.
		expect((await storage.registrations.get(ALICE))!.answers.beds).toBe("two");
		await s.press("Next part");
		await s.submit("save", { "a:flight": "BA1", "a:city": "Rome", "a:beds": 2 });
		expect(s.toast?.message).toBe(`Saved ${ALICE}.`);
		expect((await storage.registrations.get(ALICE))!.answers).toMatchObject({ travel: "Fly", phone: "1", flight: "BA1", city: "Rome", beds: 2 });
	});

	it.each(["the form", "their answers"])("won't save over %s changing while a registration is open", async (what) => {
		const bio = question({ name: "bio", type: "text" });
		await activeForm([bio]);
		await storage.registrations.put(ALICE, registration(ALICE, { answers: { bio: "old" } }));
		const s = await (await on("/registrations")).press("Edit");
		const id = s.form("save").block_id;
		if (what === "the form") await storage.forms.put("f1", storedForm([bio, question({ name: "allergies", type: "text" })], { version: 2 }));
		const theirs = registration(ALICE, { answers: { bio: "old", allergies: "nuts" }, updatedAt: what === "the form" ? "2026-01-01T00:00:00.000Z" : "2026-03-01T00:00:00.000Z" });
		await storage.registrations.put(ALICE, theirs);
		for (let i = 0; i < 2; i++) {
			await s.submit("save", { "a:bio": "new" });
			expect(s.problem).toMatch(/nothing was saved/);
			expect(s.form("save").block_id).toBe(id);
		}
		expect(await storage.registrations.get(ALICE)).toEqual(theirs);
		await s.press("Load the latest version");
		await s.submit("save", { "a:bio": "new" });
		expect((await storage.registrations.get(ALICE))!.answers).toMatchObject({ bio: "new", ...(what === "the form" ? { allergies: "nuts" } : {}) });
	});

	it("misses no one when someone saves while the CSV is being read", async () => {
		await activeForm([question({ name: "bio", type: "textarea" })]);
		const did = (i: number) => `did:web:g${String(i).padStart(2, "0")}.example`;
		const row = (i: number, updatedAt = `2026-01-01T00:00:${String(i).padStart(2, "0")}.000Z`) => registration(did(i), { answers: { bio: "x".repeat(1900) }, updatedAt });
		for (let i = 0; i < 60; i++) await storage.registrations.put(did(i), row(i));
		const real = storage.registrations.query.bind(storage.registrations);
		let reads = 0;
		storage.registrations.query = async (options) => {
			const page = await real(options);
			if (options?.orderBy?.updatedAt === "asc" && ++reads === 1) await storage.registrations.put(did(5), row(5, "2026-02-01T00:00:00.000Z"));
			return page;
		};
		const s = await (await on("/registrations")).press("Show CSV");
		let all = s.field("csvDone", "csv").initial_value as string;
		while (s.has("Next part")) all += (await s.press("Next part")).field("csvDone", "csv").initial_value;
		expect(new Set([...all.matchAll(/did:web:g\d+/g)].map((m) => m[0])).size).toBe(60);
	});

	it("stops a CSV whose columns changed between parts", async () => {
		await activeForm([question({ name: "bio", type: "textarea" })]);
		for (let i = 0; i < 60; i++) await storage.registrations.put(`did:web:g${i}.example`, registration(`did:web:g${i}.example`, { answers: { bio: "x".repeat(1900) } }));
		const s = await (await on("/registrations")).press("Show CSV");
		await storage.forms.put("f1", storedForm([question({ name: "phone", type: "tel" }), question({ name: "bio", type: "textarea" })], { version: 2 }));
		await s.press("Next part");
		expect(s.problem).toMatch(/start from the first part/);
		expect(s.has("Show CSV")).toBe(true);
	});

	it("gives the whole CSV in parts, each person once, with one header", async () => {
		await activeForm([question({ name: "bio", type: "textarea" })]);
		for (let i = 0; i < 230; i++) {
			await storage.registrations.put(`did:web:g${i}.example`, registration(`did:web:g${i}.example`, { answers: { bio: i % 3 ? "=short" : `"é"\n${"x".repeat(1900)}` }, updatedAt: `2026-01-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z` }));
		}
		const s = await (await on("/registrations")).press("Show CSV");
		let csv = s.field("csvDone", "csv").initial_value as string;
		let parts = 1;
		for (; s.has("Next part"); parts++) {
			await s.press("Next part");
			csv += s.field("csvDone", "csv").initial_value;
		}
		expect(parts).toBeGreaterThan(2);
		expect(csv.match(/handle,did,status/g)).toHaveLength(1);
		const dids = [...csv.matchAll(/did:web:g\d+\.example/g)].map((m) => m[0]);
		expect(dids).toHaveLength(230);
		expect(new Set(dids).size).toBe(230);
		// Formula triggers stay neutralised.
		expect(csv).toContain("'=short");
		await s.submit("csvDone");
		expect(s.rows).toHaveLength(50);
	});

	it("names someone whose answers don't fit, and carries on after them", async () => {
		const many = Array.from({ length: 40 }, (_, i) => question({ name: `q${i}`, type: "textarea" }));
		await activeForm(many);
		await storage.registrations.put(ALICE, registration(ALICE, { handle: "alice.example", answers: Object.fromEntries(many.map((q) => [q.name, "x".repeat(2000)])) }));
		await storage.registrations.put(BOB, registration(BOB, { updatedAt: "2026-02-01T00:00:00.000Z" }));
		const s = await (await on("/registrations")).press("Show CSV");
		expect(s.text).toContain("alice.example isn't in this part.");
		await s.press("Next part");
		expect(s.field("csvDone", "csv").initial_value).toContain(BOB);
	});

	it("can show another form's registrations", async () => {
		await activeForm(fields);
		await storage.forms.put("f2", storedForm([], { name: "Last year", slug: "old", status: "closed" }));
		await storage.registrations.put(BOB, registration(BOB, { formId: "f2" }));
		const s = await on("/registrations");
		expect(s.rows).toHaveLength(0);
		await s.choose("Another form", "Last year");
		expect(s.rows.map((r) => r.who)).toEqual([BOB]);
	});
});

describe("registration form", () => {
	it("builds a form from nothing and makes it active", async () => {
		const s = await on("/form");
		await s.submit("create", { name: "Retreat 2027" });
		expect(s.toast?.type).toBe("success");
		const add = async (type: string, values: Record<string, unknown>) => {
			await s.press("Add question");
			await s.submit("startQuestion", { type });
			await s.submit("saveQuestion", values);
			expect(s.problem).toBeUndefined();
		};
		await add("text", { label: "Your name", required: true, minLength: 2 });
		await add("select", { label: "Travel", options: "Fly\nDrive my car\nBy boat | boat" });
		await add("text", { label: "Flight number", when: "travel", op: "eq", value: "By boat" });
		await add("agreement", { label: "Waiver", required: true, agreementTitle: "Waiver", agreementBody: "Text", agreementVersion: "1" });
		await add("email", { label: "Email" });
		const [{ id, data }] = (await storage.forms.query({})).items as [{ id: string; data: StoredForm }];
		expect(data).toMatchObject({ name: "Retreat 2027", slug: "retreat-2027", status: "draft" });
		expect(data.pages[0]!.fields).toMatchObject([
			{ name: "your_name", type: "text", required: true, validation: { minLength: 2 } },
			{ name: "travel", options: [{ label: "Fly", value: "fly" }, { label: "Drive my car", value: "drive_my_car" }, { label: "By boat", value: "boat" }] },
			{ name: "flight_number", condition: { field: "travel", op: "eq", value: "boat" } },
			{ name: "waiver", agreement: { title: "Waiver", body: "Text", version: "1" } },
			{ name: "email", type: "email" },
		]);
		await s.press("Back to forms");
		await s.press("Make active");
		expect(await kv.get(ACTIVE_FORM_KEY)).toBe(id);
		expect(s.rows[0].status).toBe("Active");
		expect(s.has("Make active")).toBe(false);
	});

	it("shows every question type, and saving one untouched changes nothing", async () => {
		const options = [{ label: "A | B", value: "x" }, { label: "Plain", value: "plain" }, { label: "日本", value: "日本" }, { label: "Odd", value: "a|b" }];
		const types = ["text", "email", "textarea", "number", "tel", "url", "date", "select", "radio", "checkbox", "checkbox-group", "hidden", "agreement", "heading"] as const;
		await activeForm(
			types.map((type, i) =>
				question({
					name: `q${i}`,
					type,
					...(["select", "radio", "checkbox-group"].includes(type) ? { options } : {}),
					...(type === "agreement" ? { agreement: { title: "T", body: "B", version: "1" } } : {}),
					...(i > 1 && type !== "heading" ? { condition: { field: "q0", op: "neq", value: "z" } } : {}),
					...(type === "text" ? { helpText: "Help", placeholder: "P", defaultValue: "D", validation: { minLength: 1, maxLength: 9 } } : {}),
				}),
			),
		);
		const before = (await theForm()).pages;
		const s = await (await on("/form")).press("Edit");
		for (let i = 0; i < types.length; i++) {
			await s.press("Edit", i);
			await s.submit("saveQuestion");
			expect(s.problem, types[i]).toBeUndefined();
		}
		expect((await theForm()).pages).toEqual(before);
	});

	it("carries a renamed answer key through conditions and the email setting", async () => {
		await activeForm([question({ name: "contact", type: "email" }), question({ name: "why", type: "text", condition: { field: "contact", op: "filled" } })], {
			settings: { deadline: null, submitLabel: "Y", declineLabel: "N", confirmationMessage: "", emailField: "contact" },
		});
		const s = await (await (await on("/form")).press("Edit")).press("Edit");
		await s.submit("saveQuestion", { name: "email" });
		const form = await theForm();
		expect(form.settings.emailField).toBe("email");
		expect(form.pages[0]!.fields[1]!.condition).toEqual({ field: "email", op: "filled" });
	});

	it("keeps an option's stored value when its label is reworded", async () => {
		const options = [{ label: "Vegitarian", value: "vegitarian" }, { label: "Odd", value: "a | b" }];
		await activeForm([question({ name: "diet", type: "select", options })]);
		const s = await (await (await on("/form")).press("Edit")).press("Edit");
		const shown = s.field("saveQuestion", "options").initial_value as string;
		await s.submit("saveQuestion", { options: `${shown.replace("Vegitarian", "Vegetarian").replace("Odd", "Even")}\nFish` });
		expect((await theForm()).pages[0]!.fields[0]!.options).toEqual([{ label: "Vegetarian", value: "vegitarian" }, { label: "Even", value: "a | b" }, { label: "Fish", value: "fish" }]);
	});

	it("changes a question's type, dropping what the old type held", async () => {
		await activeForm([question({ name: "size", type: "select", options: [{ label: "S", value: "s" }] })]);
		const s = await (await (await on("/form")).press("Edit")).press("Edit");
		await s.choose(/^Type:/, "Number");
		expect((await theForm()).pages[0]!.fields[0]!.type).toBe("select");
		await s.submit("saveQuestion", { min: 1 });
		expect((await theForm()).pages[0]!.fields[0]).toEqual({ id: "id-size", type: "number", label: "size", name: "size", required: false, width: "full", validation: { min: 1 } });
	});

	it("moves questions, across pages too, and refuses to put a condition before its question", async () => {
		await activeForm([question({ name: "a", type: "text" }), question({ name: "b", type: "text", condition: { field: "a", op: "filled" } })]);
		const s = await (await on("/form")).press("Edit");
		await s.press("Form pages");
		await s.press("Add page");
		await s.press("Back to the form");
		await s.choose("Move", "Up", 1);
		expect(s.problem).toMatch(/b depends on “a”, which comes after it/);
		expect(await names()).toEqual([["a", "b"], []]);
		await s.choose("Move", "Down", 1);
		expect(await names()).toEqual([["a"], ["b"]]);
		await s.choose("Move", "Down", 0);
		expect(s.problem).toBeUndefined();
		expect(await names()).toEqual([[], ["a", "b"]]);
		await s.choose("Move", "Up", 0);
		expect(await names()).toEqual([["a"], ["b"]]);
	});

	it("removes questions and pages, with the conditions that depended on them", async () => {
		await activeForm([question({ name: "a", type: "text" }), question({ name: "b", type: "text", condition: { field: "a", op: "filled" } })]);
		const s = await (await (await on("/form")).press("Edit")).press("Edit");
		await s.press("Remove question");
		expect(await names()).toEqual([["b"]]);
		expect((await theForm()).pages[0]!.fields[0]!.condition).toBeUndefined();
		await s.press("Form pages");
		expect(s.has("Remove page 1")).toBe(false);
		await s.press("Add page");
		await s.submit("saveTitles", { title1: "Travel" });
		expect((await theForm()).pages[1]!.title).toBe("Travel");
		await s.press("Remove page 1");
		expect(await names()).toEqual([[]]);
	});

	it("reads the deadline in the organizer's offset, and leaves one it didn't change alone", async () => {
		const deadline = "2026-09-02T06:59:59.000Z";
		await activeForm([], { settings: { deadline, submitLabel: "Y", declineLabel: "N", confirmationMessage: "" } });
		const s = await (await (await on("/form")).press("Edit")).press("Form settings");
		await s.submit("saveSettings");
		expect((await theForm()).settings.deadline).toBe(deadline);
		await s.press("Form settings");
		await s.submit("saveSettings", { date: "2026-09-01", time: "9:30", offset: "-07:00" });
		expect((await theForm()).settings.deadline).toBe("2026-09-01T09:30:00-07:00");
		await s.press("Form settings");
		await s.submit("saveSettings", { time: "25:00" });
		expect(s.problem).toMatch(/24-hour time/);
		await s.submit("saveSettings", { date: "" });
		expect((await theForm()).settings.deadline).toBeNull();
	});

	it("never overwrites someone else's save", async () => {
		await activeForm([question({ name: "a", type: "text" })]);
		const mine = await (await (await on("/form")).press("Edit")).press("Edit");
		const theirs = await (await (await on("/form")).press("Edit")).press("Edit");
		const mover = await (await on("/form")).press("Edit");
		await theirs.submit("saveQuestion", { label: "Theirs" });
		const id = mine.form("saveQuestion").block_id;
		for (let i = 0; i < 2; i++) {
			await mine.submit("saveQuestion", { label: "Mine" });
			expect(mine.problem).toMatch(/Someone else changed this form/);
			// Still the same form on screen, so what was typed is still there.
			expect(mine.form("saveQuestion").block_id).toBe(id);
		}
		expect((await theForm()).pages[0]!.fields[0]!.label).toBe("Theirs");
		await mine.press("Load the latest version");
		await mine.submit("saveQuestion", { label: "Mine" });
		expect((await theForm()).pages[0]!.fields[0]!.label).toBe("Mine");
		expect(mover.text).toContain("Add question");
	});

	it("goes back to the list when the form or question is gone", async () => {
		await activeForm([question({ name: "a", type: "text" })]);
		const s = await (await on("/form")).press("Edit");
		await storage.forms.delete("f1");
		await s.press("Edit");
		expect(s.problem).toBe("Form not found.");
		expect(s.text).toContain("New form's name");
	});

	it("explains each problem with a form", async () => {
		await activeForm([question({ name: "a", type: "text" })]);
		const s = await (await (await on("/form")).press("Edit")).press("Edit");
		await s.submit("saveQuestion", { name: "Bad Name" });
		expect(s.problem).toMatch(/lowercase letters, digits or _/);
		expect(logged).toEqual([]);
	});
});

describe("the biggest sites", () => {
	const long = (n: number) => "語".repeat(n);

	it("shows full lists within EmDash's limits", async () => {
		const fields = Array.from({ length: 200 }, (_, i) => question({ name: `question_${i}_${"n".repeat(40)}`, type: "text", label: long(500), required: true }));
		const pages = Array.from({ length: 20 }, (_, i) => ({ title: long(200), fields: fields.slice(i * 10, i * 10 + 10) }));
		await activeForm([], { name: long(200), pages });
		for (let i = 0; i < 60; i++) {
			const did = `did:web:${"g".repeat(200)}${i}.example`;
			const handle = `${"h".repeat(200)}${i}.example`;
			await storage.forms.put(`x${i}`, storedForm([], { name: long(200), slug: `s${i}`, status: "closed" }));
			await storage.invites.put(`allow:${handle}`, { kind: "allow", handle, did, createdAt: "t" });
			await storage.waitlist.put(did, { did, handle, email: `${"e".repeat(300)}@x.co`, status: "waiting", createdAt: "t", promotedAt: null });
			await storage.registrations.put(did, registration(did, { handle }));
		}
		const full = async (s: Screen) => {
			expect(s.rows).toHaveLength(50);
			expect(s.has("Next page") || s.has("More questions")).toBe(true);
		};
		const invites = await on("/invites");
		await full(invites);
		await full(await invites.press("Waitlist"));
		await full(await on("/registrations"));
		const form = await on("/form");
		await full(form);
		await form.act("open", JSON.stringify({ s: { view: "list" }, a: "f1" }));
		await full(form);
		await form.press("More questions");
		await form.press("Edit", 49);
		expect(form.field("saveQuestion", "when").options.length).toBeGreaterThan(90);
		await form.press("Back to the form");
		await form.press("Form settings");
		await form.press("Back to the form");
		await form.press("Form pages");
		expect(logged).toEqual([]);
	});

	it("shows a message, not a broken page, if a page is ever too big", async () => {
		await activeForm([question({ name: "a", type: "text", helpText: "x" })]);
		await storage.forms.put("f1", storedForm([question({ name: "a", type: "text", label: "x".repeat(70_000) })]));
		const s = await (await on("/form")).press("Edit");
		expect(s.problem).toBe("There's too much here to show on one page.");
		expect(logged).toHaveLength(1);
	});

	it("hides unexpected errors, and logs them", async () => {
		storage.invites.query = async () => {
			throw new Error("SECRET table missing");
		};
		const s = await on("/invites");
		expect(s.problem).toBe("Something went wrong. Try again.");
		expect(s.text).not.toContain("SECRET");
		expect(JSON.stringify(logged)).toContain("SECRET");
	});
});
