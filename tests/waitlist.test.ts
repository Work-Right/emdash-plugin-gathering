import { describe, expect, it } from "vitest";

import { addInvites, inviteId } from "../src/invites.js";
import type { Invite, WaitlistEntry } from "../src/storage.js";
import {
	backfillHandle,
	getWaitlistEntry,
	isWaitlistEmail,
	joinWaitlist,
	listWaitlist,
	markPromoted,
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
		expect(isWaitlistEmail(`${"x".repeat(310)}@example.com`)).toBe(false);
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
		expect(entry!.handle).toBe("alice.example");
		expect(entry!.email).toBe("b@example.com");
	});

	it("takes a newly verified handle", async () => {
		const { waitlist } = colls();
		await joinWaitlist(waitlist, { did: ALICE, handle: null, email: "a@example.com", now: T0 });
		expect((await joinWaitlist(waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T1 }))!.handle).toBe("alice.example");
	});

	it("puts a promoted entry back to waiting (its invite was removed)", async () => {
		const c = colls();
		await joinWaitlist(c.waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T0 });
		await promoteWaitlistEntry(c, ALICE, T1);
		const entry = await joinWaitlist(c.waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T2, isInvited: async () => false });
		expect(entry).toMatchObject({ status: "waiting", promotedAt: null, createdAt: T0 });
	});
});

describe("joinWaitlist racing a promote", () => {
	it("re-checks invites before rewriting a promoted entry, and refuses if invited", async () => {
		const c = colls();
		await joinWaitlist(c.waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T0 });
		await promoteWaitlistEntry(c, ALICE, T1);
		const invited = async () => (await c.invites.query({ where: { did: ALICE }, limit: 1 })).items.length > 0;
		expect(await joinWaitlist(c.waitlist, { did: ALICE, handle: null, email: "b@example.com", now: T2, isInvited: invited })).toBeNull();
		expect(await getWaitlistEntry(c.waitlist, ALICE)).toMatchObject({ status: "promoted", promotedAt: T1, email: "a@example.com" });
	});

	it("re-checks after losing a write race (a promote landed between read and write)", async () => {
		const c = colls();
		await joinWaitlist(c.waitlist, { did: ALICE, handle: "alice.example", email: "a@example.com", now: T0 });
		let checks = 0;
		// Simulate: the first compareAndSet loses to a concurrent promote.
		const realCas = c.waitlist.compareAndSet.bind(c.waitlist);
		let raced = false;
		c.waitlist.compareAndSet = async (id, rev, data) => {
			if (!raced) {
				raced = true;
				await promoteWaitlistEntry(c, ALICE, T1);
			}
			return realCas(id, rev, data);
		};
		const res = await joinWaitlist(c.waitlist, {
			did: ALICE,
			handle: null,
			email: "b@example.com",
			now: T2,
			isInvited: async () => {
				checks++;
				return (await c.invites.count()) > 0;
			},
		});
		expect(res).toBeNull();
		expect(checks).toBe(1);
		expect(await getWaitlistEntry(c.waitlist, ALICE)).toMatchObject({ status: "promoted" });
	});

	it("doesn't re-check on a plain first join", async () => {
		const c = colls();
		let checks = 0;
		const entry = await joinWaitlist(c.waitlist, { did: ALICE, handle: null, email: "a@example.com", now: T0, isInvited: async () => (checks++, false) });
		expect(entry).toMatchObject({ status: "waiting" });
		expect(checks).toBe(0);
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

describe("markPromoted", () => {
	it("marks a waiting entry promoted once, and ignores a missing one", async () => {
		const { waitlist } = colls();
		await joinWaitlist(waitlist, { did: ALICE, handle: null, email: "a@example.com", now: T0 });
		await markPromoted(waitlist, ALICE, T1);
		await markPromoted(waitlist, ALICE, T2);
		expect(await getWaitlistEntry(waitlist, ALICE)).toMatchObject({ status: "promoted", promotedAt: T1 });
		await markPromoted(waitlist, BOB, T1);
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
