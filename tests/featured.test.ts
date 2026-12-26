import { describe, expect, it, vi } from "vitest";

import { profilesFor } from "../src/appview.js";
import {
	BLURB_MAX,
	consoleAttendees,
	hydrateAttendees,
	moveFeatured,
	setFeatured,
	shownAttendees,
	validateBlurb,
} from "../src/site/featured.js";
import type { Featured, Registration } from "../src/storage.js";
import { createFakeCollection } from "./fake-storage.js";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const C = "did:plc:cccccccccccccccccccccccc";

const reg = (did: string, status: Registration["status"], name: string): Registration => ({
	did,
	handle: null,
	formId: "f",
	formVersion: 1,
	status,
	answers: { name },
	agreements: {},
	agreedAt: null,
	createdAt: "t",
	updatedAt: "t",
});

async function setup() {
	const c = { registrations: createFakeCollection<Registration>(), featured: createFakeCollection<Featured>() };
	await c.registrations.put(A, reg(A, "confirmed", "Ada"));
	await c.registrations.put(B, reg(B, "confirmed", "Bo"));
	await c.registrations.put(C, reg(C, "declined", "Cy"));
	return c;
}

describe("validateBlurb", () => {
	it("collapses whitespace and caps at 140 characters", () => {
		expect(validateBlurb("  builds  \n feeds ")).toEqual({ ok: true, value: "builds feeds" });
		expect(validateBlurb("é".repeat(BLURB_MAX))).toMatchObject({ ok: true });
		expect(validateBlurb("x".repeat(BLURB_MAX + 1))).toEqual({ ok: false, error: "Blurbs max out at 140 characters." });
		expect(validateBlurb(3)).toMatchObject({ ok: false });
	});
});

describe("setFeatured / shownAttendees / moveFeatured", () => {
	it("only confirmed registrants can be featured", async () => {
		const c = await setup();
		expect(await setFeatured(c, C, { shown: true }, "t")).toEqual({ ok: false, error: "Only confirmed registrants can appear on the site." });
		expect(await setFeatured(c, "did:plc:nobody", { shown: true }, "t")).toMatchObject({ ok: false });
	});

	it("showing a card puts it at the end; omitted fields keep their value", async () => {
		const c = await setup();
		await setFeatured(c, B, { blurb: "feeds" }, "t1");
		await setFeatured(c, A, { shown: true, blurb: "labelers" }, "t2");
		await setFeatured(c, B, { shown: true }, "t3");
		expect(await shownAttendees(c)).toEqual([
			{ did: A, blurb: "labelers" },
			{ did: B, blurb: "feeds" },
		]);
		expect(await moveFeatured(c, B, "up")).toBe(true);
		expect((await shownAttendees(c)).map((a) => a.did)).toEqual([B, A]);
		expect(await moveFeatured(c, B, "up")).toBe(false);
	});

	it("reordering renumbers every shown card, so a declined one can't tie on return", async () => {
		const c = await setup();
		await c.registrations.put(C, reg(C, "confirmed", "Cy"));
		for (const d of [A, B, C]) await setFeatured(c, d, { shown: true }, "t");
		await c.registrations.put(B, reg(B, "declined", "Bo"));
		expect(await moveFeatured(c, C, "up")).toBe(true);
		const positions = (await Promise.all([A, B, C].map((d) => c.featured.get(d)))).map((f) => f!.position);
		expect(new Set(positions).size).toBe(3);
		await c.registrations.put(B, reg(B, "confirmed", "Bo"));
		// C swapped places with A; B kept its slot between them.
		expect((await shownAttendees(c)).map((a) => a.did)).toEqual([C, B, A]);
	});

	it("a later decline drops the card without touching the curation", async () => {
		const c = await setup();
		await setFeatured(c, A, { shown: true }, "t");
		await c.registrations.put(A, reg(A, "declined", "Ada"));
		expect(await shownAttendees(c)).toEqual([]);
		expect(await c.featured.get(A)).toMatchObject({ shown: true });
	});

	it("the console lists confirmed registrants, shown cards first", async () => {
		const c = await setup();
		await setFeatured(c, B, { shown: true, blurb: "feeds" }, "t");
		expect(await consoleAttendees(c)).toEqual([
			{ did: B, name: "Bo", handle: null, shown: true, blurb: "feeds" },
			{ did: A, name: "Ada", handle: null, shown: false, blurb: "" },
		]);
	});

	it("the console gives the saved handle, and never guesses a name from another field", async () => {
		const c = await setup();
		await c.registrations.put(A, { ...reg(A, "confirmed", "  "), handle: "zed.test", answers: { name: "  ", full_name: "Ada L." } });
		expect((await consoleAttendees(c)).map((r) => [r.did, r.name, r.handle])).toEqual([
			[B, "Bo", null],
			[A, null, "zed.test"],
		]);
	});
});

describe("profilesFor", () => {
	const http = (profiles: unknown[]) => ({ fetch: vi.fn(async () => Response.json({ profiles })) });

	it("batches by 25 and keeps only appview-verified handles for the DID asked about", async () => {
		const dids = Array.from({ length: 30 }, (_, i) => `did:plc:${String(i).padStart(24, "a")}`);
		const h = {
			fetch: vi.fn(async (url: string) => {
				const actors = new URL(url).searchParams.getAll("actors");
				return Response.json({ profiles: actors.map((did) => ({ did, handle: `${did.slice(-4)}.test` })) });
			}),
		};
		const out = await profilesFor(h, dids);
		expect(h.fetch).toHaveBeenCalledTimes(2);
		expect(new URL(h.fetch.mock.calls[0]![0]).pathname).toBe("/xrpc/app.bsky.actor.getProfiles");
		expect(Object.keys(out)).toHaveLength(30);

		const bad = await profilesFor(
			http([
				{ did: A, handle: "handle.invalid" },
				{ did: "did:plc:someoneelse", handle: "b.test" },
				{ did: C, handle: "Cy.Test", displayName: " Cy  C ", avatar: "https://cdn.bsky.app/a.jpg" },
			]),
			[A, B, C],
		);
		expect(bad).toEqual({ [C]: { handle: "cy.test", displayName: " Cy  C ", avatar: "https://cdn.bsky.app/a.jpg" } });
	});

	it("is empty on failure or without network access", async () => {
		expect(await profilesFor(undefined, [A])).toEqual({});
		expect(await profilesFor({ fetch: vi.fn(async () => new Response("x", { status: 500 })) }, [A])).toEqual({});
		expect(await profilesFor({ fetch: vi.fn(async () => { throw new Error("down"); }) }, [A])).toEqual({});
	});
});

describe("hydrateAttendees", () => {
	it("drops anyone without a verified profile and keeps only https avatars", () => {
		const cards = hydrateAttendees(
			[
				{ did: A, blurb: "labelers" },
				{ did: B, blurb: "feeds" },
			],
			{
				[A]: { handle: "ada.test", displayName: "  Ada   L ", avatar: "http://insecure.example/a.jpg" },
			},
		);
		expect(cards).toEqual([{ did: A, handle: "ada.test", displayName: "Ada L", avatar: null, blurb: "labelers" }]);
	});
});
