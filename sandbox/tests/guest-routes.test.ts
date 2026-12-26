import { createPluginRuntimeTestHost, type PluginRuntimeTestHost } from "@emdash-cms/plugin-test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Invite, Photo, Registration, Section, StoredForm } from "../../src/storage.js";

/** Every route through EmDash's real dispatcher and sandbox runner, with the built plugin. */

const ALICE = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const PRIVATE = ["me", "register", "decline", "waitlist/join", "sections"];
const OPEN = "2999-01-01T00:00:00Z";
const PASSED = "2020-01-01T00:00:00Z";

let host: PluginRuntimeTestHost;
type User = Awaited<ReturnType<PluginRuntimeTestHost["fixtures"]["user"]>>;

beforeEach(async () => {
	host = await createPluginRuntimeTestHost();
});
afterEach(async () => {
	await host.dispose();
});

const put = (collection: string, id: string, value: unknown) => host.fixtures.plugin.storage(collection, id, value);

/** What the appview says, by DID. */
const HANDLES: Record<string, string> = { [ALICE]: "alice.example", [BOB]: "bob.example" };

/** The test host uses up a response per request, so queue one before each call. */
async function appviewAnswers() {
	for (const [did, handle] of Object.entries(HANDLES)) {
		const url = `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`;
		await host.http.respond(url, Response.json({ did, handle }));
	}
}

/** Someone signed in through Atmosphere Login. */
async function guest(did: string): Promise<User> {
	return host.fixtures.user({ email: `${did.replaceAll(":", "-")}@atproto.invalid`, role: "subscriber" });
}

/** The way a site that signs guests in itself calls the plugin (`siteGuests`). */
const siteGuest = (did: string) => ({ id: did, email: "", name: null, role: 10, createdAt: "2026-01-01T00:00:00Z" }) as unknown as User;

/** GET without a body, POST with one. */
async function call(name: string, user?: User, body?: unknown) {
	await appviewAnswers();
	const response = await host.actions.routes.request(name, {
		method: body === undefined ? "GET" : "POST",
		headers: { "X-EmDash-Request": "1" },
		...(user ? { user } : {}),
		...(body === undefined ? {} : { body }),
	});
	const json = (await response.json()) as { data?: any; error?: { code: string } };
	return { status: response.status, headers: response.headers, result: json.data, error: json.error };
}

const invite = (over: Partial<Invite>): Invite => ({ kind: "allow", handle: null, did: null, createdAt: "t0", ...over });
const inviteAlice = () => put("invites", "allow:alice.example", invite({ handle: "alice.example" }));

async function form(deadline: string) {
	const value: StoredForm = {
		name: "Registration",
		slug: "registration",
		settings: { deadline, submitLabel: "Yes", declineLabel: "No", confirmationMessage: "See you." },
		pages: [{ fields: [{ id: "name", type: "text", label: "Name", name: "name", required: true, width: "full" }] }],
		status: "active",
		version: 1,
		createdAt: "t0",
		updatedAt: "t0",
	};
	await put("forms", "f1", value);
	await host.fixtures.plugin.kv("state:activeFormId", "f1");
}

const refused = (code: string, status: number) => ({ ok: false, error: { code, status } });

describe("who gets in", () => {
	it("refuses anonymous callers everywhere but attendees", async () => {
		for (const name of PRIVATE) expect((await call(name)).status, name).toBe(401);
		const { status, headers, result } = await call("attendees");
		expect({ status, result }).toEqual({ status: 200, result: { ok: true, data: { attendees: [] } } });
		expect(headers.get("cache-control")).toBe("public, max-age=60");
	});

	it("refuses an EmDash user who didn't sign in with atproto", async () => {
		const user = await host.fixtures.user({ email: "sam@example.com", role: "subscriber" });
		expect((await call("me", user)).result).toMatchObject(refused("UNAUTHORIZED", 401));
	});

	it("tells an uninvited guest nothing", async () => {
		await form(OPEN);
		await put("sections", "s1", section({}));
		const bob = await guest(BOB);
		expect((await call("me", bob)).result).toMatchObject({ ok: true, data: { did: BOB, tier: "public", invited: false, form: null } });
		expect((await call("register", bob, { answers: { name: "Bob" } })).result).toMatchObject(refused("FORBIDDEN", 403));
		expect((await call("decline", bob, {})).result).toMatchObject(refused("FORBIDDEN", 403));
		expect((await call("sections", bob)).result).toEqual({ ok: true, data: { tier: "public", sections: [], updates: [] } });
		expect(await host.inspect.storage.list("registrations")).toEqual([]);
	});

	it("takes a DID from the site only when the setting is on", async () => {
		await put("invites", "allow:alice", invite({ did: ALICE }));
			expect((await call("me", siteGuest(ALICE))).result).toMatchObject(refused("UNAUTHORIZED", 401));
		const saved = await host.actions.plugin.updateSettings({ siteGuests: true });
		expect(saved.success).toBe(true);
		expect((await call("me", siteGuest(ALICE))).result).toMatchObject({ ok: true, data: { did: ALICE, invited: true } });
		// A DID in the request is still not an identity.
		const bob = await guest(BOB);
		expect((await call("me", bob, { did: ALICE, user: siteGuest(ALICE) })).result).toMatchObject({ data: { did: BOB, invited: false } });
	});
});

describe("registering", () => {
	it("pins the invite to the DID, registers and shows it back", async () => {
		await form(OPEN);
		await inviteAlice();
		const alice = await guest(ALICE);
		expect((await call("me", alice)).result).toMatchObject({ ok: true, data: { tier: "invited", gate: { open: true }, form: { id: "f1" }, registration: null } });
		expect(await host.inspect.storage.get<Invite>("invites", "allow:alice.example")).toMatchObject({ did: ALICE });
		expect((await call("register", alice, { answers: { name: "Alice" } })).result).toMatchObject({ ok: true, data: { registration: { status: "confirmed" } } });
		expect((await call("me", alice)).result.data.registration).toMatchObject({ did: ALICE, answers: { name: "Alice" } });
	});

	it("explains bad input and wrong answers", async () => {
		await form(OPEN);
		await inviteAlice();
		const alice = await guest(ALICE);
		expect((await call("register", alice, { answers: [] })).result).toMatchObject(refused("VALIDATION_ERROR", 400));
		const missing = (await call("register", alice, { answers: {} })).result;
		expect(missing).toMatchObject(refused("BAD_REQUEST", 400));
		expect(missing.error.details.errors).toHaveProperty("name");
	});

	it("closes at the deadline except for a late pass, and still takes declines", async () => {
		await form(PASSED);
		await inviteAlice();
		const alice = await guest(ALICE);
		const answers = { answers: { name: "Alice" } };
		expect((await call("register", alice, answers)).result).toMatchObject(refused("FORBIDDEN", 403));
		expect((await call("decline", alice, {})).result).toMatchObject({ ok: true, data: { registration: { status: "declined" } } });
		await put("invites", "latePass:alice", invite({ kind: "latePass", did: ALICE }));
		expect((await call("register", alice, answers)).result).toMatchObject({ ok: true });
	});
});

it("lets an uninvited guest ask in, and turns away an invited one", async () => {
	await inviteAlice();
	const bob = await guest(BOB);
	expect((await call("waitlist/join", bob, { email: "nope" })).result).toMatchObject(refused("BAD_REQUEST", 400));
	expect((await call("waitlist/join", bob, { email: "bob@example.com" })).result).toMatchObject({ ok: true, data: { waitlist: "member" } });
	expect(await host.inspect.storage.get("waitlist", BOB)).toMatchObject({ email: "bob@example.com", handle: "bob.example" });
	const alice = await guest(ALICE);
	expect((await call("waitlist/join", alice, { email: "a@example.com" })).result).toMatchObject(refused("CONFLICT", 409));
	expect(await host.inspect.storage.get("waitlist", ALICE)).toBeNull();
});

function section(over: Partial<Section>): Section {
	return { title: "Venue", body: "Here.", visibility: "invited", kind: "section", publishedAt: null, position: 1, createdAt: "t0", updatedAt: "t0", updatedBy: "u", ...over };
}
const photo = (over: Partial<Photo>): Photo => ({ sectionId: "s1", alt: "The barn", width: 4, height: 3, contentType: "image/jpeg", position: 1, createdAt: "t0", ...over });

it("never shows an invited guest hidden sections or uncaptioned photos", async () => {
	await inviteAlice();
	await put("sections", "s1", section({}));
	await put("sections", "s2", section({ title: "Secret", visibility: "hidden", position: 2 }));
	await put("sections", "u1", section({ title: "News", kind: "update", publishedAt: "2026-01-01" }));
	await put("sections", "u2", section({ title: "Secret news", kind: "update", publishedAt: "2026-01-02", visibility: "hidden" }));
	await put("photos", "p1", photo({}));
	await put("photos", "p2", photo({ alt: "", position: 2 }));
	await put("photos", "p3", photo({ sectionId: "s2" }));
	const { result } = await call("sections", await guest(ALICE));
	expect(result.ok).toBe(true);
	expect(result.data.sections.map((s: any) => [s.id, s.photos.map((p: any) => p.id)])).toEqual([["s1", ["p1"]]]);
	expect(result.data.updates.map((u: any) => u.id)).toEqual(["u1"]);
});

it("lists only curated, confirmed people, with nothing from their registration", async () => {
	const reg = (did: string, status: Registration["status"]): Registration => ({
		did, handle: null, formId: "f1", formVersion: 1, status, answers: { name: "Legal Name" }, agreements: {}, agreedAt: null, createdAt: "t0", updatedAt: "t0",
	});
	const CAROL = "did:plc:cccccccccccccccccccccccc";
	const card = (shown: boolean, position: number) => ({ blurb: "Hi", shown, position, updatedAt: "t0" });
	await put("registrations", ALICE, reg(ALICE, "confirmed"));
	await put("featured", ALICE, card(true, 1));
	await put("registrations", BOB, reg(BOB, "declined"));
	await put("featured", BOB, card(true, 2));
	await put("registrations", CAROL, reg(CAROL, "confirmed"));
	await put("featured", CAROL, card(false, 3));
	await host.http.respond(
		`https://public.api.bsky.app/xrpc/app.bsky.actor.getProfiles?actors=${encodeURIComponent(ALICE)}`,
		Response.json({ profiles: [{ did: ALICE, handle: "alice.example", displayName: "Alice" }] }),
	);
	expect((await call("attendees")).result).toEqual({
		ok: true,
		data: { attendees: [{ did: ALICE, handle: "alice.example", displayName: "Alice", avatar: null, blurb: "Hi" }] },
	});
});
