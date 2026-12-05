import { describe, expect, it } from "vitest";

import {
	confirmRegistration,
	declineRegistration,
	editRegistration,
	getRegistration,
	listRegistrations,
	registrationCounts,
} from "../src/registrations.js";
import type { Registration, StoredForm } from "../src/storage.js";
import { createFakeCollection } from "./fake-storage.js";

const DID = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";

const form: StoredForm = {
	name: "R",
	slug: "r",
	status: "active",
	version: 3,
	createdAt: "t0",
	updatedAt: "t0",
	settings: { deadline: null, submitLabel: "Go", declineLabel: "No", confirmationMessage: "" },
	pages: [
		{
			fields: [
				{ id: "name", type: "text", label: "Name", name: "name", required: true, width: "full" },
				{ id: "notes", type: "textarea", label: "Notes", name: "notes", required: false, width: "full" },
				{
					id: "waiver",
					type: "agreement",
					label: "Waiver",
					name: "waiver",
					required: true,
					width: "full",
					agreement: { title: "Waiver", body: "…", version: "w1" },
				},
			],
		},
	],
};

const coll = () => createFakeCollection<Registration>();
const base = { did: DID, handle: "alice.example", formId: "f1", form };

describe("confirmRegistration", () => {
	it("stores answers and accepted agreement versions", async () => {
		const c = coll();
		const res = await confirmRegistration(c, { ...base, raw: { name: "Alice", waiver: "on" }, now: "t1" });
		expect(res.ok).toBe(true);
		expect(await getRegistration(c, DID)).toEqual({
			did: DID,
			handle: "alice.example",
			formId: "f1",
			formVersion: 3,
			status: "confirmed",
			answers: { name: "Alice", notes: null },
			agreements: { waiver: "w1" },
			agreedAt: "t1",
			createdAt: "t1",
			updatedAt: "t1",
		});
	});

	it("edits in place, keeping createdAt and agreedAt when agreements don't change", async () => {
		const c = coll();
		await confirmRegistration(c, { ...base, raw: { name: "Alice", waiver: "on" }, now: "t1" });
		await confirmRegistration(c, { ...base, raw: { name: "Alice B", waiver: "on" }, now: "t2" });
		const r = (await getRegistration(c, DID))!;
		expect(r).toMatchObject({ createdAt: "t1", updatedAt: "t2", agreedAt: "t1", answers: { name: "Alice B" } });
	});

	it("re-stamps agreedAt when a newer agreement version is accepted", async () => {
		const c = coll();
		await confirmRegistration(c, { ...base, raw: { name: "Alice", waiver: "on" }, now: "t1" });
		const v2 = structuredClone(form);
		v2.pages[0]!.fields[2]!.agreement!.version = "w2";
		await confirmRegistration(c, { ...base, form: v2, raw: { name: "Alice", waiver: "on" }, now: "t2" });
		expect(await getRegistration(c, DID)).toMatchObject({ agreements: { waiver: "w2" }, agreedAt: "t2" });
	});

	it("writes nothing when validation fails", async () => {
		const c = coll();
		const res = await confirmRegistration(c, { ...base, raw: { name: "" }, now: "t1" });
		expect(res).toEqual({ ok: false, errors: { name: "Required.", waiver: "Please read and accept this." } });
		expect(await getRegistration(c, DID)).toBeNull();
	});
});

describe("declineRegistration", () => {
	it("declines without answers, and keeps answers when declining after confirming", async () => {
		const c = coll();
		const fresh = await declineRegistration(c, { ...base, now: "t1" });
		expect(fresh).toMatchObject({ status: "declined", answers: {}, agreements: {}, agreedAt: null });

		const c2 = coll();
		await confirmRegistration(c2, { ...base, raw: { name: "Alice", waiver: "on" }, now: "t1" });
		const declined = await declineRegistration(c2, { ...base, now: "t2" });
		expect(declined).toMatchObject({
			status: "declined",
			answers: { name: "Alice" },
			agreements: { waiver: "w1" },
			createdAt: "t1",
			updatedAt: "t2",
		});
	});
});

describe("editRegistration (organizer)", () => {
	it("changes answers but never status or agreements", async () => {
		const c = coll();
		await confirmRegistration(c, { ...base, raw: { name: "Alice", waiver: "on" }, now: "t1" });
		await declineRegistration(c, { ...base, now: "t2" });
		const res = await editRegistration(c, { did: DID, form, raw: { name: "Alice C", notes: "vegan", waiver: "" }, now: "t3" });
		expect(res.ok).toBe(true);
		expect(await getRegistration(c, DID)).toMatchObject({
			status: "declined",
			answers: { name: "Alice C", notes: "vegan" },
			agreements: { waiver: "w1" },
			agreedAt: "t1",
			updatedAt: "t3",
		});
	});

	it("returns errors and writes nothing on invalid answers", async () => {
		const c = coll();
		await confirmRegistration(c, { ...base, raw: { name: "Alice", waiver: "on" }, now: "t1" });
		expect(await editRegistration(c, { did: DID, form, raw: { name: "" }, now: "t2" })).toEqual({
			ok: false,
			errors: { name: "Required." },
		});
		expect((await getRegistration(c, DID))!.updatedAt).toBe("t1");
	});

	it("doesn't require fields on a declined registration, but still checks their format", async () => {
		const withEmail: StoredForm = {
			...form,
			pages: [
				{
					fields: [
						...form.pages[0]!.fields,
						{ id: "email", type: "email", label: "Email", name: "email", required: true, width: "full" },
					],
				},
			],
		};
		const c = coll();
		await declineRegistration(c, { ...base, form: withEmail, now: "t1" });
		const res = await editRegistration(c, { did: DID, form: withEmail, raw: { notes: "can't travel" }, now: "t2" });
		expect(res).toMatchObject({ ok: true, registration: { status: "declined", answers: { name: null, notes: "can't travel", email: null } } });
		expect(await editRegistration(c, { did: DID, form: withEmail, raw: { email: "nope" }, now: "t3" })).toEqual({
			ok: false,
			errors: { email: "Enter a valid email." },
		});
	});

	it("patches: answers left out of the edit keep their stored values; an explicit empty value clears", async () => {
		const c = coll();
		await confirmRegistration(c, { ...base, raw: { name: "Alice", notes: "vegan", waiver: "on" }, now: "t1" });
		const res = await editRegistration(c, { did: DID, form, raw: { name: "Alice C" }, now: "t2" });
		expect(res).toMatchObject({ ok: true, registration: { answers: { name: "Alice C", notes: "vegan" } } });
		await editRegistration(c, { did: DID, form, raw: { notes: "" }, now: "t3" });
		expect((await getRegistration(c, DID))!.answers).toEqual({ name: "Alice C", notes: null });
	});

	it("404s a missing registration", async () => {
		await expect(editRegistration(coll(), { did: DID, form, raw: {}, now: "t" })).rejects.toMatchObject({ status: 404 });
	});
});

describe("listRegistrations / registrationCounts", () => {
	it("lists one form's registrations and counts by status", async () => {
		const c = coll();
		await confirmRegistration(c, { ...base, raw: { name: "A", waiver: "on" }, now: "t1" });
		await declineRegistration(c, { ...base, did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", handle: null, now: "t1" });
		await declineRegistration(c, { ...base, did: "did:plc:cccccccccccccccccccccccc", handle: null, formId: "other", now: "t1" });
		const regs = await listRegistrations(c, "f1");
		expect(regs).toHaveLength(2);
		expect(registrationCounts(regs)).toEqual({ confirmed: 1, declined: 1 });
	});
});
