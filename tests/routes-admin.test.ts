import { describe, expect, it } from "vitest";

import type { FormDefinition } from "../src/forms/types.js";
import { createAdminHandlers } from "../src/routes/admin.js";
import { createVisitorHandlers } from "../src/routes/visitor.js";
import { fakeCtx, fakeKv, fakeStorage, visitor } from "./fixtures.js";

const ALICE = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const ADMIN = { id: "admin", email: "admin@example.com", name: "Admin", role: 50, createdAt: "t0" };

const definition: FormDefinition = {
	name: "Registration",
	slug: "registration",
	settings: { deadline: null, submitLabel: "I'm in", declineLabel: "Can't make it", confirmationMessage: "" },
	pages: [
		{
			fields: [
				{ id: "name", type: "text", label: "Name", name: "name", required: true, width: "full" },
				{ id: "notes", type: "textarea", label: "Notes", name: "notes", required: false, width: "full" },
			],
		},
	],
};

function setup() {
	const storage = fakeStorage();
	const kv = fakeKv();
	const now = () => new Date("2026-09-01T00:00:00Z");
	const admin = createAdminHandlers({ now });
	const visitorHandlers = createVisitorHandlers({ now });
	const ctx = (input?: unknown, user: unknown = ADMIN) =>
		fakeCtx({ storage, kv, user: user as never, input, handles: { [ALICE]: "alice.example" } });
	return { storage, kv, admin, visitorHandlers, ctx };
}

async function activeForm(s: ReturnType<typeof setup>) {
	const saved = await s.admin.formsSave(s.ctx({ id: null, definition, revision: null }));
	await s.admin.formsActivate(s.ctx({ id: saved.id }));
	return saved.id;
}

describe("invites", () => {
	it("adds, lists and removes", async () => {
		const s = setup();
		expect(await s.admin.invitesAdd(s.ctx({ kind: "allow", entries: ["alice.example", "bad entry"] }))).toEqual({
			added: ["alice.example"],
			skipped: ["bad entry"],
		});
		const { invites } = await s.admin.invitesList(s.ctx({ kind: "allow" }));
		expect(invites).toEqual([{ id: "allow:alice.example", invite: expect.objectContaining({ handle: "alice.example" }) }]);
		expect(await s.admin.invitesRemove(s.ctx({ id: "allow:alice.example" }))).toEqual({ removed: true });
		expect((await s.admin.invitesList(s.ctx({ kind: "allow" }))).invites).toEqual([]);
	});
});

describe("forms", () => {
	it("saves, lists, gets and activates", async () => {
		const s = setup();
		const id = await activeForm(s);
		const got = await s.admin.formsGet(s.ctx({ id }));
		expect(got.form).toMatchObject({ slug: "registration", status: "active", version: 1 });
		const updated = await s.admin.formsSave(s.ctx({ id, definition: { ...definition, name: "Reg 2" }, revision: got.revision }));
		expect(updated.id).toBe(id);
		expect((await s.admin.formsList(s.ctx({}))).forms).toEqual([
			expect.objectContaining({ id, form: expect.objectContaining({ name: "Reg 2", version: 2 }) }),
		]);
	});

	it("rejects an invalid definition with a 400", async () => {
		const s = setup();
		await expect(
			s.admin.formsSave(s.ctx({ id: null, definition: { ...definition, slug: "Bad Slug" }, revision: null })),
		).rejects.toMatchObject({ status: 400 });
	});

	it("404s an unknown form", async () => {
		const s = setup();
		await expect(s.admin.formsGet(s.ctx({ id: "nope" }))).rejects.toMatchObject({ status: 404 });
	});
});

describe("registrations", () => {
	it("lists, edits and exports the active form's registrations", async () => {
		const s = setup();
		await activeForm(s);
		await s.admin.invitesAdd(s.ctx({ kind: "allow", entries: [ALICE] }));
		await s.visitorHandlers.register(s.ctx({ answers: { name: "Alice" } }, visitor(ALICE)));

		const list = await s.admin.registrationsList(s.ctx({}));
		expect(list.counts).toEqual({ confirmed: 1, declined: 0 });
		expect(list.registrations[0]).toMatchObject({ did: ALICE, answers: { name: "Alice" } });

		const edited = await s.admin.registrationsEdit(s.ctx({ did: ALICE, answers: { name: "Alice C", notes: "=1+1" } }));
		expect(edited.registration.answers).toEqual({ name: "Alice C", notes: "=1+1" });
		await expect(s.admin.registrationsEdit(s.ctx({ did: ALICE, answers: { name: "" } }))).rejects.toMatchObject({
			status: 400,
			details: { errors: { name: "Required." } },
		});

		const res = await s.admin.registrationsExport(s.ctx({}));
		expect(res.status).toBe(200);
		expect(new Headers(res.headers).get("content-type")).toBe("text/csv; charset=utf-8");
		expect(res.body).toMatchObject({ kind: "text" });
		const body = (res.body as { value: string }).value;
		expect(body.split("\r\n")[0]).toBe("handle,did,status,name,notes,agreed_at,updated_at");
		expect(body).toContain("'=1+1");
	});

	it("404s listing when no form is active", async () => {
		const s = setup();
		await expect(s.admin.registrationsList(s.ctx({}))).rejects.toMatchObject({ status: 404 });
	});
});

describe("import", () => {
	it("imports into the given form", async () => {
		const s = setup();
		const id = await activeForm(s);
		const res = await s.admin.importData(
			s.ctx({ formId: id, allowlist: [{ handle: "alice.example", did: ALICE }], latePasses: [], registrations: [] }),
		);
		expect(res).toEqual({ invites: 1, latePasses: 0, registrations: 0, sections: 0, photos: 0, featured: 0, kept: 0, notes: [] });
	});

	it("accepts site sections, photos and featured rows", async () => {
		const s = setup();
		const id = await activeForm(s);
		const res = await s.admin.importData(
			s.ctx({
				formId: id,
				allowlist: [],
				latePasses: [],
				registrations: [],
				sections: [{ id: 2, title: "Schedule", body: "", visibility: "invited", position: 1, updated_at: "t", updated_by: "seed" }],
				photos: [
					{ id: "11111111-1111-4111-8111-111111111111", section_id: 2, alt: "", width: 4, height: 3, content_type: "image/webp", position: 1, created_at: "t" },
				],
				featured: [{ did: ALICE, blurb: "hi", shown: 1, position: 1, updated_at: "t" }],
			}),
		);
		expect(res).toMatchObject({ sections: 1, photos: 1, featured: 1, notes: [] });
		await expect(
			s.admin.importData(s.ctx({ formId: id, allowlist: [], latePasses: [], registrations: [], featured: [{ did: ALICE, shown: 2 }] })),
		).rejects.toThrow();
	});

	it("404s an unknown form", async () => {
		const s = setup();
		await expect(
			s.admin.importData(s.ctx({ formId: "nope", allowlist: [], latePasses: [], registrations: [] })),
		).rejects.toMatchObject({ status: 404 });
	});
});
