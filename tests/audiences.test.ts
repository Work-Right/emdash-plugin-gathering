import { describe, expect, it } from "vitest";

import {
	audienceCounts,
	audienceMembers,
	buildPeople,
	type Person,
	recipientsFor,
	resolveExtras,
} from "../src/broadcasts/audiences.js";
import type { FormDefinition } from "../src/forms/types.js";
import type { Invite, Registration, WaitlistEntry } from "../src/storage.js";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const C = "did:plc:cccccccccccccccccccccccc";
const D = "did:plc:dddddddddddddddddddddddd";

const form: FormDefinition = {
	name: "R",
	slug: "r",
	settings: { deadline: null, submitLabel: "Go", declineLabel: "No", confirmationMessage: "" },
	pages: [{ fields: [{ id: "email", name: "email", type: "email", label: "Email", required: false, width: "full" }] }],
};

const invite = (over: Partial<Invite>): Invite => ({ kind: "allow", handle: null, did: null, createdAt: "t", ...over });
const reg = (did: string, status: Registration["status"], email: string | null, handle: string | null = null): Registration => ({
	did,
	handle,
	formId: "f",
	formVersion: 1,
	status,
	answers: email === null ? {} : { email },
	agreements: {},
	agreedAt: null,
	createdAt: "t",
	updatedAt: "t",
});

/**
 * A: DID invite, confirmed. B: handle invite (pinned by registering), declined.
 * C: handle invite, never signed in. D: registered without an invite (removed later).
 * E: DID invite, no response, also holds a late pass.
 */
const E = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";
function people(): Person[] {
	return buildPeople(
		[
			invite({ did: A }),
			invite({ handle: "b.test" }),
			invite({ handle: "c.test" }),
			invite({ did: E }),
			invite({ kind: "latePass", did: E }),
		],
		[reg(A, "confirmed", "a@example.com", "a.test"), reg(B, "declined", "B@Example.com", "b.test"), reg(D, "confirmed", "a@EXAMPLE.com", "d.test")],
		form,
	);
}
const keys = (rs: Array<{ key: string }>) => rs.map((r) => r.key).sort();

describe("buildPeople", () => {
	it("merges invites with registrations, by DID then by handle", () => {
		const ps = people();
		expect(ps).toHaveLength(5);
		expect(ps.find((p) => p.key === A)).toEqual({ key: A, did: A, handle: "a.test", email: "a@example.com", invited: true, status: "confirmed", waiting: false });
		expect(ps.find((p) => p.key === B)).toMatchObject({ did: B, handle: "b.test", invited: true, status: "declined" });
		expect(ps.find((p) => p.key === "handle:c.test")).toEqual({
			key: "handle:c.test",
			did: null,
			handle: "c.test",
			email: null,
			invited: true,
			status: null,
			waiting: false,
		});
		expect(ps.find((p) => p.key === D)).toMatchObject({ invited: false, status: "confirmed" });
		expect(ps.find((p) => p.key === E)).toMatchObject({ invited: true, status: null, email: null });
	});

	it("has no emails without a form", () => {
		expect(buildPeople([], [reg(A, "confirmed", "a@example.com")], null)[0]!.email).toBeNull();
	});
});

describe("audienceMembers", () => {
	it("selects by invite and registration status", () => {
		const ps = people();
		expect(keys(audienceMembers("invited", ps))).toEqual(keys([{ key: A }, { key: B }, { key: "handle:c.test" }, { key: E }]));
		expect(keys(audienceMembers("confirmed", ps))).toEqual([A, D].sort());
		expect(keys(audienceMembers("declined", ps))).toEqual([B]);
		expect(keys(audienceMembers("no_response", ps))).toEqual(keys([{ key: "handle:c.test" }, { key: E }]));
	});
});

describe("recipientsFor", () => {
	it("email drops people without an address and dedupes addresses case-insensitively", () => {
		const rs = recipientsFor("confirmed", people(), [], "email");
		expect(rs).toEqual([{ key: A, did: A, handle: "a.test", email: "a@example.com" }]);
	});

	it("DM keeps everyone with a DID or handle", () => {
		expect(keys(recipientsFor("no_response", people(), [], "dm"))).toEqual(keys([{ key: "handle:c.test" }, { key: E }]));
	});

	it("adds extras after the audience; the audience row wins but a blank email is filled", () => {
		const ps = people();
		const extras = [
			{ key: E, did: E, handle: null, email: "e@example.com" },
			{ key: "email:z@example.com", did: null, handle: null, email: "z@example.com" },
		];
		const rs = recipientsFor("no_response", ps, extras, "email");
		expect(rs).toEqual([
			{ key: E, did: E, handle: null, email: "e@example.com" },
			{ key: "email:z@example.com", did: null, handle: null, email: "z@example.com" },
		]);
	});

	it("null audience means extras only", () => {
		const extras = [{ key: B, did: B, handle: "b.test", email: null }];
		expect(recipientsFor(null, people(), extras, "dm")).toEqual(extras);
	});
});

describe("resolveExtras", () => {
	it("accepts known people by key, DID or handle", () => {
		const res = resolveExtras([A, "@B.test", "handle:c.test", A], people(), "dm");
		expect(res).toEqual({
			ok: true,
			recipients: [
				{ key: A, did: A, handle: "a.test", email: "a@example.com" },
				{ key: B, did: B, handle: "b.test", email: "B@Example.com" },
				{ key: "handle:c.test", did: null, handle: "c.test", email: null },
			],
		});
	});

	it("takes ad-hoc addresses only on their channel", () => {
		expect(resolveExtras(["New@Example.com"], [], "email")).toEqual({
			ok: true,
			recipients: [{ key: "email:new@example.com", did: null, handle: null, email: "New@Example.com" }],
		});
		expect(resolveExtras(["new.test", C], [], "dm")).toEqual({
			ok: true,
			recipients: [
				{ key: "handle:new.test", did: null, handle: "new.test", email: null },
				{ key: C, did: C, handle: null, email: null },
			],
		});
		expect(resolveExtras(["new@example.com"], [], "dm")).toEqual({ ok: false, bad: ["new@example.com"] });
		expect(resolveExtras(["new.test", "not a thing"], [], "email")).toEqual({ ok: false, bad: ["new.test", "not a thing"] });
	});

	it("on email, refuses a known person who has no address instead of dropping them silently", () => {
		expect(resolveExtras(["c.test", A], people(), "email")).toEqual({ ok: false, bad: ["c.test"] });
	});
});

describe("audienceCounts", () => {
	it("counts per channel", () => {
		expect(audienceCounts(people())).toEqual([
			{ id: "invited", label: "Everyone invited", counts: { email: 2, dm: 4 } },
			{ id: "confirmed", label: "Confirmed", counts: { email: 1, dm: 2 } },
			{ id: "declined", label: "Declined", counts: { email: 1, dm: 1 } },
			{ id: "no_response", label: "Invited, no response", counts: { email: 0, dm: 2 } },
			{ id: "waitlist", label: "Waitlist", counts: { email: 0, dm: 0 } },
		]);
	});
});

describe("waitlist audience", () => {
	const F = "did:plc:ffffffffffffffffffffffff";
	const G = "did:plc:gggggggggggggggggggggggg";
	const entry = (did: string, status: WaitlistEntry["status"], email: string, handle: string | null = null): WaitlistEntry => ({
		did,
		handle,
		email,
		status,
		createdAt: "t",
		promotedAt: status === "promoted" ? "t" : null,
	});
	/**
	 * F: waiting, never registered. G: waiting, but since invited by handle
	 * (not by promote). E: promoted (DID invite), no registration.
	 * C: waiting with a stored handle matching the unpinned handle invite.
	 */
	function withWaitlist(): Person[] {
		return buildPeople(
			[invite({ did: E }), invite({ handle: "g.test" })],
			[reg(A, "confirmed", "a@example.com", "a.test")],
			form,
			[entry(F, "waiting", "f@example.com", "f.test"), entry(G, "waiting", "g@example.com", "g.test"), entry(E, "promoted", "e@example.com"), entry(A, "waiting", "other@example.com")],
		);
	}

	it("is waiting entries without an invite", () => {
		const ps = withWaitlist();
		expect(ps.find((p) => p.key === F)).toEqual({ key: F, did: F, handle: "f.test", email: "f@example.com", invited: false, status: null, waiting: true });
		expect(keys(audienceMembers("waitlist", ps))).toEqual([A, F].sort());
		expect(ps.find((p) => p.key === G)).toMatchObject({ invited: true, waiting: true });
	});

	it("uses the waitlist email only when the registration has none", () => {
		const ps = withWaitlist();
		expect(ps.find((p) => p.key === A)!.email).toBe("a@example.com");
		// A promoted waitlister can be nudged to register by email.
		expect(ps.find((p) => p.key === E)).toMatchObject({ email: "e@example.com", invited: true, waiting: false });
		expect(recipientsFor("no_response", ps, [], "email").map((r) => r.email)).toEqual(["e@example.com", "g@example.com"]);
	});

	it("counts and resolves waitlisters on both channels", () => {
		const ps = withWaitlist();
		expect(audienceCounts(ps).find((a) => a.id === "waitlist")).toEqual({ id: "waitlist", label: "Waitlist", counts: { email: 2, dm: 2 } });
		expect(resolveExtras(["f.test"], ps, "email")).toEqual({ ok: true, recipients: [{ key: F, did: F, handle: "f.test", email: "f@example.com" }] });
	});
});
