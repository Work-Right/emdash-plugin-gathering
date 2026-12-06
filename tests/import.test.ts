import { describe, expect, it } from "vitest";

import { type BuildtreatExport, importBuildtreat } from "../src/import.js";
import { inviteId } from "../src/invites.js";
import type { Featured, Invite, Photo, Registration, Section, WaitlistEntry } from "../src/storage.js";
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
	return {
		invites: createFakeCollection<Invite>(),
		registrations: createFakeCollection<Registration>(),
		sections: createFakeCollection<Section>(),
		photos: createFakeCollection<Photo>(),
		featured: createFakeCollection<Featured>(),
		waitlist: createFakeCollection<WaitlistEntry>(),
	};
}

describe("importBuildtreat", () => {
	it("maps allowlist, late passes and registrations", async () => {
		const s = setup();
		const res = await importBuildtreat(s, input(), "now");
		expect(res).toEqual({
			invites: 2,
			latePasses: 1,
			registrations: 2,
			sections: 0,
			photos: 0,
			featured: 0,
			waitlist: 0,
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

	it("imports waitlist rows (migration 0003), insert-only, skipping bad ones", async () => {
		const s = setup();
		const C = "did:plc:cccccccccccccccccccccccc";
		const waitlist = [
			{ did: A, handle: "@A.Test", email: " a@example.com ", created_at: "2026-08-12T00:00:00Z", promoted_at: null },
			{ did: B, handle: null, email: "b@example.com", created_at: "2026-08-13T00:00:00Z", promoted_at: "2026-08-20T00:00:00Z" },
			{ did: "nope", handle: null, email: "x@example.com", created_at: "t", promoted_at: null },
			{ did: C, handle: "c.test", email: "not an email", created_at: "t", promoted_at: null },
		];
		const res = await importBuildtreat(s, { ...input(), registrations: [], waitlist }, "now");
		expect(res.waitlist).toBe(2);
		expect(res.notes).toEqual(['skipped a waitlist row with invalid DID "nope"', `skipped waitlist ${C}: invalid email`]);
		expect(await s.waitlist.get(A)).toEqual({
			did: A,
			handle: "a.test",
			email: "a@example.com",
			status: "waiting",
			createdAt: "2026-08-12T00:00:00Z",
			promotedAt: null,
		});
		expect(await s.waitlist.get(B)).toMatchObject({ status: "promoted", promotedAt: "2026-08-20T00:00:00Z", handle: null });

		await s.waitlist.put(A, { ...(await s.waitlist.get(A))!, email: "changed@example.com" });
		const again = await importBuildtreat(s, { ...input(), registrations: [], waitlist }, "now");
		expect(again.waitlist).toBe(0);
		expect((await s.waitlist.get(A))!.email).toBe("changed@example.com");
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

describe("importBuildtreat: site content", () => {
	const P1 = "11111111-1111-4111-8111-111111111111";
	const P2 = "22222222-2222-4222-8222-222222222222";
	const site = (): BuildtreatExport => ({
		formId: "f1",
		allowlist: [],
		latePasses: [],
		registrations: [],
		sections: [
			{ id: 1, title: "About", body: "Public copy", visibility: "public", position: 1, updated_at: "2026-11-01T00:00:00Z", updated_by: "seed" },
			{ id: 3, title: "Schedule", body: "Day one", visibility: "invited", position: 3, updated_at: "2026-11-02T00:00:00Z", updated_by: "did:plc:x" },
			{ id: 4, title: "Draft", body: "", visibility: "hidden", position: 4, updated_at: "2026-11-03T00:00:00Z", updated_by: "seed" },
			{ id: 9, title: "Arrivals", body: "Shuttle at 3", visibility: "invited", position: 9, updated_at: "2026-12-01T00:00:00Z", updated_by: "seed", kind: "update", published_at: "2026-12-03" },
		],
		photos: [
			{ id: P1, section_id: 3, alt: "The room", width: 800, height: 600, content_type: "image/jpeg", position: 1, created_at: "2026-11-02T00:00:00Z" },
			{ id: P2, section_id: 1, alt: "Public", width: 10, height: 10, content_type: "image/png", position: 1, created_at: "2026-11-02T00:00:00Z" },
		],
		featured: [
			{ did: A, blurb: "Builds feeds", shown: 1, position: 2, updated_at: "2026-11-05T00:00:00Z" },
			{ did: "not-a-did", blurb: "", shown: 0, position: 3, updated_at: "2026-11-05T00:00:00Z" },
		],
	});

	it("imports invited and hidden sections, their photos and featured cards; public ones stay behind", async () => {
		const s = setup();
		const res = await importBuildtreat(s, site(), "now");
		expect(res).toMatchObject({ sections: 3, photos: 1, featured: 1, kept: 0 });
		expect(res.notes).toEqual([
			"skipped public section 1 (public sections become EmDash content)",
			`skipped photo ${P2}: its section wasn't imported`,
			'skipped a featured row with invalid DID "not-a-did"',
		]);
		expect(await s.sections.get("bt-3")).toEqual({
			title: "Schedule",
			body: "Day one",
			visibility: "invited",
			kind: "section",
			publishedAt: null,
			position: 3,
			createdAt: "2026-11-02T00:00:00Z",
			updatedAt: "2026-11-02T00:00:00Z",
			updatedBy: "did:plc:x",
		});
		expect(await s.sections.get("bt-9")).toMatchObject({ kind: "update", publishedAt: "2026-12-03" });
		expect(await s.photos.get(P1)).toEqual({
			sectionId: "bt-3",
			alt: "The room",
			width: 800,
			height: 600,
			contentType: "image/jpeg",
			position: 1,
			createdAt: "2026-11-02T00:00:00Z",
		});
		expect(await s.featured.get(A)).toEqual({ blurb: "Builds feeds", shown: true, position: 2, updatedAt: "2026-11-05T00:00:00Z" });
	});

	it("trims photo alt text and caps it at 300 characters, with a note", async () => {
		const s = setup();
		const long = ` ${"a".repeat(310)} `;
		const res = await importBuildtreat(s, { ...site(), photos: [{ ...site().photos![0]!, alt: long }] }, "now");
		expect((await s.photos.get(P1))!.alt).toBe("a".repeat(300));
		expect(res.notes).toContain(`photo ${P1}: alt text cut to 300 characters`);
	});

	it("is insert-only for site content too", async () => {
		const s = setup();
		await importBuildtreat(s, site(), "now");
		await s.sections.put("bt-3", { ...(await s.sections.get("bt-3"))!, title: "Edited since" });
		const again = await importBuildtreat(s, site(), "now");
		expect(again).toMatchObject({ sections: 0, photos: 0, featured: 0, kept: 5 });
		expect((await s.sections.get("bt-3"))!.title).toBe("Edited since");
	});

	it("skips rows that wouldn't validate", async () => {
		const s = setup();
		const res = await importBuildtreat(
			s,
			{
				...site(),
				sections: [{ id: 5, title: " ", body: "", visibility: "invited", position: 1, updated_at: "t", updated_by: "x" }],
				photos: [{ id: "../evil", section_id: 5, alt: "", width: 1, height: 1, content_type: "image/jpeg", position: 1, created_at: "t" }],
				featured: [{ did: A, blurb: "x".repeat(141), shown: 1, position: 1, updated_at: "t" }],
			},
			"now",
		);
		expect(res).toMatchObject({ sections: 0, photos: 0, featured: 0 });
		expect(res.notes).toEqual([
			"skipped section 5: Give the section a title.",
			'skipped a photo with invalid id "../evil"',
			`skipped featured ${A}: Blurbs max out at 140 characters.`,
		]);
	});
});
