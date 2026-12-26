import { describe, expect, it } from "vitest";

import { addInvites, addInvitesBatch, inviteId, listInvites, matchInvite, removeInvite } from "../src/invites.js";
import type { Invite } from "../src/storage.js";
import { createFakeCollection } from "./fake-storage.js";

const NOW = "2026-12-04T12:00:00.000Z";
const ALICE = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const MALLORY = "did:plc:qqqqqqqqqqqqqqqqqqqqqqqq";

function coll() {
	return createFakeCollection<Invite>();
}

describe("addInvites", () => {
	it("adds handles (normalized) and DIDs, skipping blanks, invalid and duplicates", async () => {
		const c = coll();
		const res = await addInvites(c, "allow", ["@Alice.Example", "", "not a handle", ALICE, "alice.example"], NOW);
		expect(res.added).toEqual(["alice.example", ALICE]);
		expect(res.skipped).toEqual(["not a handle", "alice.example"]);
		expect(await c.get(inviteId("allow", "alice.example"))).toEqual({
			kind: "allow",
			handle: "alice.example",
			did: null,
			createdAt: NOW,
		});
		expect(await c.get(inviteId("allow", ALICE))).toEqual({
			kind: "allow",
			handle: null,
			did: ALICE,
			createdAt: NOW,
		});
	});

	it("never overwrites an existing (possibly pinned) invite", async () => {
		const c = coll();
		await addInvites(c, "allow", ["alice.example"], NOW);
		await matchInvite(c, "allow", { did: ALICE, verifiedHandle: "alice.example" });
		const res = await addInvites(c, "allow", ["alice.example"], "later");
		expect(res.skipped).toEqual(["alice.example"]);
		expect((await c.get(inviteId("allow", "alice.example")))!.did).toBe(ALICE);
	});
});

describe("matchInvite", () => {
	it("matches by DID", async () => {
		const c = coll();
		await addInvites(c, "allow", [ALICE], NOW);
		expect(await matchInvite(c, "allow", { did: ALICE, verifiedHandle: null })).toBe(true);
	});

	it("matches by verified handle and pins the DID", async () => {
		const c = coll();
		await addInvites(c, "allow", ["alice.example"], NOW);
		expect(await matchInvite(c, "allow", { did: ALICE, verifiedHandle: "alice.example" })).toBe(true);
		expect((await c.get(inviteId("allow", "alice.example")))!.did).toBe(ALICE);
		// Later the handle changes; the pinned DID still matches.
		expect(await matchInvite(c, "allow", { did: ALICE, verifiedHandle: "alice.new" })).toBe(true);
	});

	it("refuses a handle already pinned to another DID", async () => {
		const c = coll();
		await addInvites(c, "allow", ["alice.example"], NOW);
		await matchInvite(c, "allow", { did: ALICE, verifiedHandle: "alice.example" });
		expect(await matchInvite(c, "allow", { did: MALLORY, verifiedHandle: "alice.example" })).toBe(false);
	});

	it("does not match without a DID row or a verified handle", async () => {
		const c = coll();
		await addInvites(c, "allow", ["alice.example"], NOW);
		expect(await matchInvite(c, "allow", { did: ALICE, verifiedHandle: null })).toBe(false);
		expect(await matchInvite(c, "allow", { did: ALICE, verifiedHandle: "bob.example" })).toBe(false);
	});

	it("keeps allow and late passes independent", async () => {
		const c = coll();
		await addInvites(c, "latePass", [ALICE], NOW);
		expect(await matchInvite(c, "allow", { did: ALICE, verifiedHandle: null })).toBe(false);
		expect(await matchInvite(c, "latePass", { did: ALICE, verifiedHandle: null })).toBe(true);
	});
});

describe("listInvites / removeInvite", () => {
	it("lists every invite of a kind across pages and removes by id", async () => {
		const c = coll();
		const handles = Array.from({ length: 120 }, (_, i) => `p${i}.example`);
		await addInvites(c, "allow", handles, NOW);
		await addInvites(c, "latePass", ["late.example"], NOW);
		const all = await listInvites(c, "allow");
		expect(all).toHaveLength(120);
		expect(await removeInvite(c, inviteId("allow", "p0.example"))).toBe(true);
		expect(await listInvites(c, "allow")).toHaveLength(119);
		expect(await removeInvite(c, "allow:missing")).toBe(false);
	});
});

describe("addInvitesBatch", () => {
	it("adds and skips what addInvites would, and never overwrites a pinned invite", async () => {
		const entries = ["@Alice.Example", "", "nope", ALICE, "alice.example", "held.example"];
		const held = { kind: "allow" as const, handle: "held.example", did: ALICE, createdAt: "before" };
		const run = async (add: typeof addInvites) => {
			const c = coll();
			await c.put(inviteId("allow", "held.example"), held);
			const { added, skipped } = await add(c, "allow", entries, NOW);
			return { added: added.sort(), skipped: skipped.sort(), rows: await listInvites(c, "allow") };
		};
		const batch = await run(addInvitesBatch);
		expect(batch).toEqual(await run(addInvites));
		expect(batch.skipped).toEqual(["alice.example", "held.example", "nope"]);
		expect(batch.rows).toContainEqual({ id: "allow:held.example", invite: held });
	});
});
