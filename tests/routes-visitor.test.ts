import { describe, expect, it } from "vitest";

import { activateForm, saveForm } from "../src/forms/store.js";
import type { FormDefinition } from "../src/forms/types.js";
import { addInvites } from "../src/invites.js";
import { createVisitorHandlers } from "../src/routes/visitor.js";
import { fakeCtx, fakeKv, fakeStorage, visitor } from "./fixtures.js";

const ALICE = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const DEADLINE = "2026-09-08T06:59:59Z";

const definition: FormDefinition = {
	name: "Registration",
	slug: "registration",
	settings: { deadline: DEADLINE, submitLabel: "I'm in", declineLabel: "Can't make it", confirmationMessage: "See you." },
	pages: [{ fields: [{ id: "name", type: "text", label: "Name", name: "name", required: true, width: "full" }] }],
};

async function setup(now = "2026-09-01T00:00:00Z") {
	const storage = fakeStorage();
	const kv = fakeKv();
	const { id } = await saveForm(storage.forms, null, definition, "t0");
	await activateForm(storage.forms, kv, id, "t0");
	await addInvites(storage.invites, "allow", ["alice.example"], "t0");
	const handlers = createVisitorHandlers({ now: () => new Date(now) });
	const ctx = (user: ReturnType<typeof visitor> | null, input?: unknown) =>
		fakeCtx({ storage, kv, user, input, handles: { [ALICE]: "alice.example", [BOB]: "bob.example" } });
	return { storage, kv, handlers, ctx, formId: id };
}

describe("me", () => {
	it("requires an atproto sign-in", async () => {
		const { handlers, ctx } = await setup();
		await expect(handlers.me(ctx(null))).rejects.toMatchObject({ status: 401 });
		await expect(
			handlers.me(ctx({ id: "p", email: "editor@example.com", name: null, role: 10, createdAt: "t" })),
		).rejects.toMatchObject({ status: 401 });
	});

	it("tells an uninvited visitor nothing about the form", async () => {
		const { handlers, ctx } = await setup();
		expect(await handlers.me(ctx(visitor(BOB)))).toEqual({
			did: BOB,
			handle: "bob.example",
			tier: "public",
			invited: false,
			latePass: false,
			gate: null,
			form: null,
			registration: null,
		});
	});

	it("gives an invited visitor the active form and gate", async () => {
		const { handlers, ctx, formId } = await setup();
		const me = await handlers.me(ctx(visitor(ALICE)));
		expect(me).toMatchObject({
			tier: "invited",
			invited: true,
			gate: { open: true, reason: "open" },
			form: { id: formId, definition: { slug: "registration" } },
			registration: null,
		});
	});
});

describe("register / decline", () => {
	it("registers an invited visitor", async () => {
		const { handlers, ctx, storage } = await setup();
		const res = await handlers.register(ctx(visitor(ALICE), { answers: { name: "Alice" } }));
		expect(res.registration).toMatchObject({ did: ALICE, handle: "alice.example", status: "confirmed", answers: { name: "Alice" } });
		expect(await storage.registrations.get(ALICE)).not.toBeNull();
	});

	it("forbids visitors who aren't invited", async () => {
		const { handlers, ctx } = await setup();
		await expect(handlers.register(ctx(visitor(BOB), { answers: { name: "Bob" } }))).rejects.toMatchObject({ status: 403 });
		await expect(handlers.decline(ctx(visitor(BOB), {}))).rejects.toMatchObject({ status: 403 });
	});

	it("returns field errors as a 400", async () => {
		const { handlers, ctx } = await setup();
		await expect(handlers.register(ctx(visitor(ALICE), { answers: {} }))).rejects.toMatchObject({
			status: 400,
			details: { errors: { name: "Required." } },
		});
	});

	it("closes after the deadline unless the visitor has a late pass", async () => {
		const late = await setup("2026-09-10T00:00:00Z");
		await expect(late.handlers.register(late.ctx(visitor(ALICE), { answers: { name: "Alice" } }))).rejects.toMatchObject({
			status: 403,
		});
		await addInvites(late.storage.invites, "latePass", [ALICE], "t1");
		const res = await late.handlers.register(late.ctx(visitor(ALICE), { answers: { name: "Alice" } }));
		expect(res.registration.status).toBe("confirmed");
	});

	it("lets a late-pass holder who isn't on the allowlist register", async () => {
		const s = await setup();
		await addInvites(s.storage.invites, "latePass", [BOB], "t1");
		expect((await s.handlers.me(s.ctx(visitor(BOB)))).tier).toBe("invited");
		const res = await s.handlers.register(s.ctx(visitor(BOB), { answers: { name: "Bob" } }));
		expect(res.registration.did).toBe(BOB);
	});

	it("always allows declining, even after the deadline", async () => {
		const late = await setup("2026-09-10T00:00:00Z");
		const res = await late.handlers.decline(late.ctx(visitor(ALICE), {}));
		expect(res.registration.status).toBe("declined");
	});

	it("404s when no form is active", async () => {
		const storage = fakeStorage();
		const kv = fakeKv();
		await addInvites(storage.invites, "allow", [ALICE], "t0");
		const handlers = createVisitorHandlers({ now: () => new Date("2026-09-01T00:00:00Z") });
		const ctx = fakeCtx({ storage, kv, user: visitor(ALICE), input: { answers: {} } });
		await expect(handlers.register(ctx)).rejects.toMatchObject({ status: 404 });
	});
});

describe("site-asserted guests (caller id is the DID)", () => {
	const siteGuest = (did: string) => ({ id: did, email: "", name: null, role: 10, createdAt: "t" });

	it("are refused unless the site opted in", async () => {
		const { ctx } = await setup();
		const off = createVisitorHandlers({ now: () => new Date("2026-09-01T00:00:00Z") });
		await expect(off.me(ctx(siteGuest(ALICE) as never))).rejects.toMatchObject({ status: 401 });
	});

	it("are recognized by DID when the site opted in", async () => {
		const { ctx } = await setup();
		const on = createVisitorHandlers({ now: () => new Date("2026-09-01T00:00:00Z"), siteGuests: true });
		expect(await on.me(ctx(siteGuest(ALICE) as never))).toMatchObject({ did: ALICE, tier: "invited", invited: true });
		const res = await on.register(ctx(siteGuest(ALICE) as never, { answers: { name: "Alice" } }));
		expect(res.registration).toMatchObject({ did: ALICE, status: "confirmed" });
	});
});
