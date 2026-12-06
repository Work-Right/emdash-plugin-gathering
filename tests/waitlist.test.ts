import { describe, expect, it } from "vitest";

import { addInvites, inviteId } from "../src/invites.js";
import type { Invite, WaitlistEntry } from "../src/storage.js";
import {
	backfillHandle,
	getWaitlistEntry,
	isWaitlistEmail,
	joinWaitlist,
	listWaitlist,
	promoteWaitlistEntry,
	removeWaitlistEntry,
	waitlistCounts,
} from "../src/waitlist.js";
import { createFakeCollection } from "./fake-storage.js";

const T0 = "2026-12-01T00:00:00.000Z";
const T1 = "2026-12-02T00:00:00.000Z";
const T2 = "2026-12-03T00:00:00.000Z";
const ALICE = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";

function colls() {
	return { waitlist: createFakeCollection<WaitlistEntry>(), invites: createFakeCollection<Invite>() };
}

describe("isWaitlistEmail", () => {
	it("uses buildtreat's rule", () => {
		expect(isWaitlistEmail("a@b.co")).toBe(true);
		expect(isWaitlistEmail("a@b")).toBe(false);
		expect(isWaitlistEmail("a b@c.co")).toBe(false);
		expect(isWaitlistEmail("")).toBe(false);
	});
});

describe("joinWaitlist", () => {
	it("adds a waiting entry keyed by DID", async () => {
		const { waitlist } = colls();
		const entry = await joinWaitlist(waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T0 });
		const expected: WaitlistEntry = {
			did: ALICE,
			handle: "alice.example",
			email: "a@example.com",
			status: "waiting",
			createdAt: T0,
			promotedAt: null,
		};
		expect(entry).toEqual(expected);
		expect(await getWaitlistEntry(waitlist, ALICE)).toEqual(expected);
	});

	it("is idempotent: rejoining updates the email and keeps createdAt", async () => {
		const { waitlist } = colls();
		await joinWaitlist(waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T0 });
		const entry = await joinWaitlist(waitlist, { did: ALICE, handle: "alice.example", email: "new@example.com", now: T1 });
		expect(entry).toMatchObject({ email: "new@example.com", createdAt: T0, status: "waiting" });
		expect(await listWaitlist(waitlist)).toHaveLength(1);
	});

	it("keeps a stored handle when this lookup failed (buildtreat #83)", async () => {
		const { waitlist } = colls();
		await joinWaitlist(waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T0 });
		const entry = await joinWaitlist(waitlist, { did: ALICE, handle: null, email: "b@example.com", now: T1 });
		expect(entry.handle).toBe("alice.example");
		expect(entry.email).toBe("b@example.com");
	});

	it("takes a newly verified handle", async () => {
		const { waitlist } = colls();
		await joinWaitlist(waitlist, { did: ALICE, handle: null, email: "a@example.com", now: T0 });
		expect((await joinWaitlist(waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T1 })).handle).toBe("alice.example");
	});

	it("puts a promoted entry back to waiting (its invite was removed)", async () => {
		const c = colls();
		await joinWaitlist(c.waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T0 });
		await promoteWaitlistEntry(c, ALICE, T1);
		const entry = await joinWaitlist(c.waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T2 });
		expect(entry).toMatchObject({ status: "waiting", promotedAt: null, createdAt: T0 });
	});
});

describe("backfillHandle", () => {
	it("fills a missing or changed handle, and leaves a missing entry alone", async () => {
		const { waitlist } = colls();
		await joinWaitlist(waitlist, { did: ALICE, handle: null, email: "a@example.com", now: T0 });
		await backfillHandle(waitlist, ALICE, "alice.example");
		expect((await getWaitlistEntry(waitlist, ALICE))!.handle).toBe("alice.example");
		await backfillHandle(waitlist, ALICE, "alice.new");
		expect((await getWaitlistEntry(waitlist, ALICE))!.handle).toBe("alice.new");
		await backfillHandle(waitlist, BOB, "bob.example");
		expect(await getWaitlistEntry(waitlist, BOB)).toBeNull();
	});
});

describe("listWaitlist / waitlistCounts / removeWaitlistEntry", () => {
	it("lists oldest first, counts by status, and removes by DID", async () => {
		const c = colls();
		await joinWaitlist(c.waitlist, { did: BOB, handle: "bob.example", email: "b@example.com", now: T1 });
		await joinWaitlist(c.waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T0 });
		await promoteWaitlistEntry(c, BOB, T2);
		const list = await listWaitlist(c.waitlist);
		expect(list.map((e) => e.did)).toEqual([ALICE, BOB]);
		expect(waitlistCounts(list)).toEqual({ waiting: 1, promoted: 1 });
		expect(await removeWaitlistEntry(c.waitlist, ALICE)).toBe(true);
		expect(await removeWaitlistEntry(c.waitlist, ALICE)).toBe(false);
		expect((await listWaitlist(c.waitlist)).map((e) => e.did)).toEqual([BOB]);
	});
});

describe("promoteWaitlistEntry", () => {
	it("adds an allow invite by DID and marks the entry promoted", async () => {
		const c = colls();
		await joinWaitlist(c.waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T0 });
		const res = await promoteWaitlistEntry(c, ALICE, T1);
		expect(res).toEqual({
			invite: "added",
			entry: { did: ALICE, handle: "alice.example", email: "a@example.com", status: "promoted", createdAt: T0, promotedAt: T1 },
		});
		expect(await c.invites.get(inviteId("allow", ALICE))).toEqual({ kind: "allow", handle: null, did: ALICE, createdAt: T1 });
	});

	it("only marks promoted when the DID already holds an invite (allow or late pass)", async () => {
		const c = colls();
		await joinWaitlist(c.waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T0 });
		await joinWaitlist(c.waitlist, { did: BOB, handle: "bob.example", email: "b@example.com", now: T0 });
		// Alice: a handle invite already pinned to her DID. Bob: a late pass.
		await addInvites(c.invites, "allow", ["alice.example"], T0);
		await c.invites.put(inviteId("allow", "alice.example"), { kind: "allow", handle: "alice.example", did: ALICE, createdAt: T0 });
		await addInvites(c.invites, "latePass", [BOB], T0);

		expect((await promoteWaitlistEntry(c, ALICE, T1))!.invite).toBe("existing");
		expect((await promoteWaitlistEntry(c, BOB, T1))!.invite).toBe("existing");
		expect(await c.invites.count()).toBe(2);
		expect((await getWaitlistEntry(c.waitlist, BOB))!.status).toBe("promoted");
	});

	it("keeps the first promotedAt on a repeat promote", async () => {
		const c = colls();
		await joinWaitlist(c.waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T0 });
		await promoteWaitlistEntry(c, ALICE, T1);
		const again = await promoteWaitlistEntry(c, ALICE, T2);
		expect(again).toMatchObject({ invite: "existing", entry: { promotedAt: T1 } });
	});

	it("returns null for someone not on the list, and adds no invite", async () => {
		const c = colls();
		expect(await promoteWaitlistEntry(c, ALICE, T0)).toBeNull();
		expect(await c.invites.count()).toBe(0);
	});
});
