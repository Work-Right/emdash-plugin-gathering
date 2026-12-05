import { describe, expect, it } from "vitest";

import { type BuildtreatExport, importBuildtreat } from "../src/import.js";
import { inviteId } from "../src/invites.js";
import type { Invite, Registration } from "../src/storage.js";
import { createFakeCollection } from "./fake-storage.js";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";

const row = (over: Record<string, unknown> = {}) => ({
	did: A,
	handle: "a.test",
	name: "Alice",
	email: "a@example.com",
	status: "confirmed",
	phone: "555",
	emergency_name: "E",
	emergency_phone: "556",
	dietary: '["vegan","other"]',
	dietary_other: "no cilantro",
	accessibility: null,
	notes: "",
	travel_arrival: "2026-12-04",
	travel_departure: "2026-12-07",
	travel_mode: "flying",
	travel_details: null,
	support_need: "partial",
	support_amount: 450,
	support_contingent: 1,
	waiver_version: "2026-08-25",
	coc_version: "2026-08-25",
	agreed_at: "2026-08-30T00:00:00Z",
	created_at: "2026-08-29T00:00:00Z",
	updated_at: "2026-08-30T00:00:00Z",
	...over,
});

const input = (): BuildtreatExport => ({
	formId: "f1",
	allowlist: [
		{ handle: "a.test", did: A },
		{ handle: "@C.Test", did: null },
	],
	latePasses: [{ handle: "b.test", did: B, granted_at: "2026-09-10T00:00:00Z" }],
	registrations: [row(), row({ did: B, handle: "b.test", status: "pending", dietary: "not json", support_contingent: 0 })],
});

function setup() {
	return { invites: createFakeCollection<Invite>(), registrations: createFakeCollection<Registration>() };
}

describe("importBuildtreat", () => {
	it("maps allowlist, late passes and registrations", async () => {
		const s = setup();
		const res = await importBuildtreat(s, input(), "now");
		expect(res).toEqual({
			invites: 2,
			latePasses: 1,
			registrations: 2,
			kept: 0,
			notes: [`${B}: dietary was not a JSON array; imported as empty`, `${B}: unknown status "pending" imported as declined`],
		});
		expect(await s.invites.get(inviteId("allow", "a.test"))).toEqual({ kind: "allow", handle: "a.test", did: A, createdAt: "now" });
		expect(await s.invites.get(inviteId("allow", "c.test"))).toMatchObject({ handle: "c.test", did: null });
		expect(await s.invites.get(inviteId("latePass", "b.test"))).toEqual({
			kind: "latePass",
			handle: "b.test",
			did: B,
			createdAt: "2026-09-10T00:00:00Z",
		});
		expect(await s.registrations.get(A)).toEqual({
			did: A,
			handle: "a.test",
			formId: "f1",
			formVersion: 1,
			status: "confirmed",
			answers: {
				name: "Alice",
				email: "a@example.com",
				phone: "555",
				emergency_name: "E",
				emergency_phone: "556",
				dietary: ["vegan", "other"],
				dietary_other: "no cilantro",
				accessibility: null,
				notes: null,
				travel_arrival: "2026-12-04",
				travel_departure: "2026-12-07",
				travel_mode: "flying",
				travel_details: null,
				support_need: "partial",
				support_amount: 450,
				support_contingent: "yes",
			},
			agreements: { waiver: "2026-08-25", coc: "2026-08-25" },
			agreedAt: "2026-08-30T00:00:00Z",
			createdAt: "2026-08-29T00:00:00Z",
			updatedAt: "2026-08-30T00:00:00Z",
		});
		expect(await s.registrations.get(B)).toMatchObject({
			status: "declined",
			answers: { dietary: [], support_contingent: "no" },
		});
	});

	it("is idempotent", async () => {
		const s = setup();
		await importBuildtreat(s, input(), "now");
		const again = await importBuildtreat(s, input(), "now");
		expect(again).toMatchObject({ invites: 0, latePasses: 0, registrations: 0, kept: 5 });
		expect(await s.invites.count()).toBe(3);
		expect(await s.registrations.count()).toBe(2);
	});

	it("never overwrites rows that already exist", async () => {
		const s = setup();
		await importBuildtreat(s, input(), "now");
		// Since the first import: a guest edited their registration and a
		// handle invite got pinned on sign-in.
		const edited = { ...(await s.registrations.get(A))!, status: "declined" as const, updatedAt: "later" };
		await s.registrations.put(A, edited);
		const C = "did:plc:cccccccccccccccccccccccc";
		await s.invites.put(inviteId("allow", "c.test"), { kind: "allow", handle: "c.test", did: C, createdAt: "now" });

		const again = await importBuildtreat(s, input(), "now");
		expect(again.kept).toBe(5);
		expect(await s.registrations.get(A)).toEqual(edited);
		expect(await s.invites.get(inviteId("allow", "c.test"))).toMatchObject({ did: C });
	});

	it("skips rows without a valid DID", async () => {
		const s = setup();
		const res = await importBuildtreat(s, { ...input(), registrations: [row({ did: "nope" })] }, "now");
		expect(res.registrations).toBe(0);
		expect(res.notes).toEqual(['skipped a registration with invalid DID "nope"']);
	});
});
