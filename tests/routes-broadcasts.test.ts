import { describe, expect, it, vi } from "vitest";

import type { FormDefinition } from "../src/forms/types.js";
import { createAdminHandlers } from "../src/routes/admin.js";
import { createBroadcastHandlers } from "../src/routes/broadcasts.js";
import { createVisitorHandlers } from "../src/routes/visitor.js";
import { fakeCtx, fakeKv, fakeStorage, visitor } from "./fixtures.js";

const ALICE = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const CAROL = "did:plc:cccccccccccccccccccccccc";
const ADMIN = { id: "admin", email: "admin@example.com", name: "Admin", role: 50, createdAt: "t0" };
const PDS = "https://pds.test";

const definition: FormDefinition = {
	name: "Registration",
	slug: "registration",
	settings: { deadline: null, submitLabel: "I'm in", declineLabel: "Can't make it", confirmationMessage: "" },
	pages: [
		{
			fields: [
				{ id: "name", type: "text", label: "Name", name: "name", required: true, width: "full" },
				{ id: "email", type: "email", label: "Email", name: "email", required: false, width: "full" },
			],
		},
	],
};

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** A scripted PDS: createSession, resolveHandle, getConvoForMembers, sendMessage. */
function pds(opts: { session?: number; failSendTo?: Record<string, { status: number; error: string }>; handles?: Record<string, string> } = {}) {
	const sent: Array<{ convoId: string; text: string }> = [];
	const fetch = vi.fn<Fetch>(async (url, init) => {
		const u = new URL(url);
		const nsid = u.pathname.replace("/xrpc/", "");
		if (nsid === "com.atproto.server.createSession") {
			return opts.session && opts.session !== 200
				? Response.json({ error: "AuthenticationRequired", message: "bad password" }, { status: opts.session })
				: Response.json({ did: "did:plc:sender", accessJwt: "jwt" });
		}
		if (nsid === "com.atproto.identity.resolveHandle") {
			const did = opts.handles?.[u.searchParams.get("handle") ?? ""];
			return did ? Response.json({ did }) : Response.json({ error: "InvalidRequest" }, { status: 400 });
		}
		if (nsid === "chat.bsky.convo.getConvoForMembers") {
			const member = u.searchParams.get("members")!;
			const fail = opts.failSendTo?.[member];
			if (fail) return Response.json({ error: fail.error }, { status: fail.status });
			return Response.json({ convo: { id: `convo-${member}` } });
		}
		if (nsid === "chat.bsky.convo.sendMessage") {
			const body = JSON.parse(String(init?.body)) as { convoId: string; message: { text: string } };
			sent.push({ convoId: body.convoId, text: body.message.text });
			return Response.json({ id: `msg-${sent.length}` });
		}
		return new Response("not found", { status: 404 });
	});
	return { fetch, sent };
}

function setup(opts: { email?: boolean; dm?: boolean; fetch?: Fetch } = {}) {
	const storage = fakeStorage();
	const kv = fakeKv();
	let clock = new Date("2026-12-05T10:00:00Z");
	const now = () => clock;
	const admin = createAdminHandlers({ now });
	const visitors = createVisitorHandlers({ now });
	const broadcasts = createBroadcastHandlers({ now, dmPds: PDS });
	const mail: Array<{ to: string; subject: string; text: string; html?: string }> = [];
	const email = { send: vi.fn(async (m: (typeof mail)[number]) => void mail.push(m)) };
	const settings = opts.dm === false ? {} : { dmHandle: "sender.test", dmAppPassword: "app-pass" };
	const ctx = (input?: unknown, user: unknown = ADMIN) =>
		fakeCtx({
			storage,
			kv,
			user: user as never,
			input,
			handles: { [ALICE]: "alice.test", [BOB]: "bob.test" },
			...(opts.email === false ? {} : { email: email as never }),
			settings,
			...(opts.fetch ? { fetch: opts.fetch } : {}),
		});
	return { storage, admin, visitors, broadcasts, ctx, email, mail, tick: (ms: number) => (clock = new Date(clock.getTime() + ms)) };
}

/** Alice confirmed with an email, Bob declined, Carol invited by handle and silent. */
async function seed(s: ReturnType<typeof setup>) {
	const saved = await s.admin.formsSave(s.ctx({ id: null, definition, revision: null }));
	await s.admin.formsActivate(s.ctx({ id: saved.id }));
	await s.admin.invitesAdd(s.ctx({ kind: "allow", entries: [ALICE, BOB, "carol.test"] }));
	await s.visitors.register(s.ctx({ answers: { name: "Alice", email: "alice@example.com" } }, visitor(ALICE)));
	await s.visitors.decline(s.ctx({}, visitor(BOB)));
}

describe("broadcasts/audiences", () => {
	it("lists people, counts and channel availability", async () => {
		const s = setup();
		await seed(s);
		const res = await s.broadcasts.audiences(s.ctx({}));
		expect(res.channels).toEqual({ email: true, dm: true });
		expect(res.people.map((p) => p.key)).toEqual([ALICE, BOB, "handle:carol.test"]);
		expect(res.audiences.find((a) => a.id === "no_response")!.counts).toEqual({ email: 0, dm: 1 });
		expect(res.audiences.find((a) => a.id === "confirmed")!.counts).toEqual({ email: 1, dm: 1 });
	});

	it("emails the waitlist: waiting entries without an invite", async () => {
		const s = setup();
		await seed(s);
		const dave = "did:plc:dddddddddddddddddddddddd";
		await s.storage.waitlist.put(dave, { did: dave, handle: "dave.test", email: "dave@example.com", status: "waiting", createdAt: "t", promotedAt: null });
		await s.storage.waitlist.put(CAROL, { did: CAROL, handle: null, email: "carol@example.com", status: "promoted", createdAt: "t", promotedAt: "t" });
		const res = await s.broadcasts.audiences(s.ctx({}));
		expect(res.audiences.find((a) => a.id === "waitlist")).toEqual({ id: "waitlist", label: "Waitlist", counts: { email: 1, dm: 1 } });
		await s.broadcasts.send(s.ctx({ channel: "email", audience: "waitlist", extras: [], subject: "Space opened", body: "Hi" }));
		expect(s.mail.map((m) => m.to)).toEqual(["dave@example.com"]);
	});

	it("reports unconfigured channels", async () => {
		const s = setup({ email: false, dm: false });
		expect((await s.broadcasts.audiences(s.ctx({}))).channels).toEqual({ email: false, dm: false });
	});
});

describe("email broadcasts", () => {
	it("sends to the audience plus an ad-hoc extra and records history", async () => {
		const s = setup();
		await seed(s);
		const res = await s.broadcasts.send(
			s.ctx({ channel: "email", audience: "confirmed", extras: ["guest@example.com"], subject: "Hello <all>", body: "**Bring** boots" }),
		);
		expect(res.run).toEqual({ sent: 2, failed: 0, stopped: null });
		expect(res.message).toBe("Sent 2.");
		expect(s.mail.map((m) => m.to)).toEqual(["alice@example.com", "guest@example.com"]);
		expect(s.mail[0]).toMatchObject({ subject: "Hello <all>", text: "**Bring** boots" });
		expect(s.mail[0]!.html).toContain("<strong>Bring</strong>");
		expect(s.mail[0]!.html).toContain("Hello &lt;all&gt;");

		const { broadcasts } = await s.broadcasts.list(s.ctx({}));
		expect(broadcasts).toHaveLength(1);
		expect(broadcasts[0]).toMatchObject({ id: res.id, channel: "email", audience: "confirmed", sentBy: "admin", runId: null, counts: { sent: 2 } });
		const { broadcast } = await s.broadcasts.get(s.ctx({ id: res.id }));
		expect(broadcast.recipients.map((r) => r.email)).toEqual(["alice@example.com", "guest@example.com"]);
		await expect(s.broadcasts.get(s.ctx({ id: "nope" }))).rejects.toMatchObject({ status: 404 });
	});

	it("a resubmitted send with the same requestId is a 409, not a second delivery", async () => {
		const s = setup();
		await seed(s);
		const input = { channel: "email", audience: "confirmed", extras: [], subject: "S", body: "B", requestId: "compose-1234" };
		expect((await s.broadcasts.send(s.ctx(input))).id).toBe("compose-1234");
		await expect(s.broadcasts.send(s.ctx(input))).rejects.toMatchObject({ status: 409 });
		expect(s.mail).toHaveLength(1);
	});

	it("stops at a retryable failure and Retry resumes from there", async () => {
		const s = setup();
		await seed(s);
		s.email.send.mockImplementationOnce(async () => {
			throw Object.assign(new Error("rate limited"), { code: "RATE_LIMITED" });
		});
		const first = await s.broadcasts.send(
			s.ctx({ channel: "email", audience: "confirmed", extras: ["x@example.com"], subject: "S", body: "B" }),
		);
		expect(first.run).toEqual({ sent: 0, failed: 0, stopped: "RATE_LIMITED" });
		expect(first.message).toBe("Sent 0. Stopped at RATE_LIMITED; retry to resume.");

		const again = await s.broadcasts.retry(s.ctx({ id: first.id }));
		expect(again.run).toEqual({ sent: 2, failed: 0, stopped: null });
		expect(s.mail.map((m) => m.to)).toEqual(["alice@example.com", "x@example.com"]);
		await expect(s.broadcasts.retry(s.ctx({ id: first.id }))).rejects.toMatchObject({ status: 400 });
	});

	it("gives up on a row that keeps failing after 3 attempts, so the rest still go out", async () => {
		const s = setup();
		await seed(s);
		s.email.send.mockImplementation(async (m) => {
			if (m.to === "alice@example.com") throw new Error("550 mailbox unavailable");
			s.mail.push(m);
		});
		const input = { channel: "email", audience: "confirmed", extras: ["x@example.com"], subject: "S", body: "B" };
		const first = await s.broadcasts.send(s.ctx(input));
		expect(first.run).toEqual({ sent: 0, failed: 0, stopped: "SEND_FAILED" });
		expect((await s.broadcasts.retry(s.ctx({ id: first.id }))).run.stopped).toBe("SEND_FAILED");
		const third = await s.broadcasts.retry(s.ctx({ id: first.id }));
		expect(third.run).toEqual({ sent: 1, failed: 1, stopped: null });
		expect(s.mail.map((m) => m.to)).toEqual(["x@example.com"]);
		const { broadcast } = await s.broadcasts.get(s.ctx({ id: first.id }));
		expect(broadcast.recipients[0]).toMatchObject({
			email: "alice@example.com",
			status: "failed",
			attempts: 3,
			detail: "550 mailbox unavailable (gave up after 3 attempts)",
		});
	});

	it("marks a hard refusal failed and keeps going", async () => {
		const s = setup();
		await seed(s);
		s.email.send.mockImplementationOnce(async () => {
			throw Object.assign(new Error("no such mailbox"), { code: "REJECTED", retryable: false });
		});
		const res = await s.broadcasts.send(
			s.ctx({ channel: "email", audience: "confirmed", extras: ["x@example.com"], subject: "S", body: "B" }),
		);
		expect(res.run).toEqual({ sent: 1, failed: 1, stopped: null });
		expect(res.message).toBe("Sent 1. 1 failed.");
	});

	it("with a sandboxed provider, skips a marked refusal and stops at a marked retryable failure", async () => {
		const s = setup();
		await seed(s);
		const failure = (marker: string) => new Error(`Plugin comail:0.2.0 hook email:deliver failed: ${marker}`);
		s.email.send.mockImplementation(async (m) => {
			if (m.to === "alice@example.com") throw failure("[email-error/1 code=INVALID_REQUEST retryable=false] bad address");
			if (m.to === "y@example.com") throw failure("[email-error/1 code=RATE_LIMITED retryable=true] slow down");
			s.mail.push(m);
		});
		const extras = ["x@example.com", "y@example.com", "z@example.com"];
		const res = await s.broadcasts.send(s.ctx({ channel: "email", audience: "confirmed", extras, subject: "S", body: "B" }));
		expect(res.run).toEqual({ sent: 1, failed: 1, stopped: "RATE_LIMITED" });
		expect(s.mail.map((m) => m.to)).toEqual(["x@example.com"]);
		const { broadcast } = await s.broadcasts.get(s.ctx({ id: res.id }));
		expect(broadcast.recipients.map((r) => [r.email, r.status, r.errorCode, r.detail])).toEqual([
			["alice@example.com", "failed", "INVALID_REQUEST", "bad address"],
			["x@example.com", "sent", null, null],
			["y@example.com", "pending", "RATE_LIMITED", "slow down"],
			["z@example.com", "pending", null, null],
		]);
	});

	it("validates before snapshotting", async () => {
		const s = setup();
		await seed(s);
		const send = (input: unknown) => s.broadcasts.send(s.ctx(input));
		await expect(send({ channel: "email", audience: "confirmed", extras: [], subject: "", body: "B" })).rejects.toMatchObject({ status: 400 });
		await expect(send({ channel: "email", audience: "no_response", extras: [], subject: "S", body: "B" })).rejects.toMatchObject({
			status: 400,
			message: expect.stringMatching(/nobody/i),
		});
		await expect(send({ channel: "email", audience: null, extras: ["new.test", "carol.test"], subject: "S", body: "B" })).rejects.toMatchObject({
			status: 400,
			details: { bad: ["new.test", "carol.test"] },
		});
		expect((await s.broadcasts.list(s.ctx({}))).broadcasts).toEqual([]);
	});

	it("is 503 without an email provider", async () => {
		const s = setup({ email: false });
		await seed(s);
		await expect(
			s.broadcasts.send(s.ctx({ channel: "email", audience: "confirmed", extras: [], subject: "S", body: "B" })),
		).rejects.toMatchObject({ status: 503 });
	});

	it("test-sends to one address", async () => {
		const s = setup();
		expect(await s.broadcasts.test(s.ctx({ channel: "email", to: "me@example.com", subject: "S", body: "B" }))).toEqual({
			message: "Test sent to me@example.com.",
		});
		await expect(s.broadcasts.test(s.ctx({ channel: "email", to: "nope", subject: "S", body: "B" }))).rejects.toMatchObject({ status: 400 });
		s.email.send.mockImplementationOnce(async () => {
			throw new Error("relay down");
		});
		await expect(s.broadcasts.test(s.ctx({ channel: "email", to: "me@example.com", subject: "S", body: "B" }))).rejects.toMatchObject({
			status: 502,
			message: expect.stringContaining("relay down"),
		});
	});
});

describe("DM broadcasts", () => {
	it("signs in, resolves unpinned handles at send time, and records the DID", async () => {
		const p = pds({ handles: { "carol.test": CAROL } });
		const s = setup({ fetch: p.fetch });
		await seed(s);
		const res = await s.broadcasts.send(s.ctx({ channel: "dm", audience: "invited", extras: [], body: "See you at example.com" }));
		expect(res.run).toEqual({ sent: 3, failed: 0, stopped: null });
		expect(p.sent.map((m) => m.convoId)).toEqual([`convo-${ALICE}`, `convo-${BOB}`, `convo-${CAROL}`]);
		const session = p.fetch.mock.calls[0]!;
		expect(session[0]).toBe(`${PDS}/xrpc/com.atproto.server.createSession`);
		expect(JSON.parse(String(session[1]?.body))).toEqual({ identifier: "sender.test", password: "app-pass" });
		const { broadcast: view } = await s.broadcasts.get(s.ctx({ id: res.id }));
		expect(view).toMatchObject({ subject: "", channel: "dm" });
		expect(view!.recipients.find((r) => r.key === "handle:carol.test")).toMatchObject({ did: CAROL, status: "sent", messageId: "msg-3" });
	});

	it("fails an unresolvable handle and a refusing recipient, and keeps going", async () => {
		const p = pds({ failSendTo: { [BOB]: { status: 400, error: "MessagesDisabled" } } });
		const s = setup({ fetch: p.fetch });
		await seed(s);
		const res = await s.broadcasts.send(s.ctx({ channel: "dm", audience: "invited", extras: [], body: "Hi" }));
		expect(res.run).toEqual({ sent: 1, failed: 2, stopped: null });
		const { broadcast: view } = await s.broadcasts.get(s.ctx({ id: res.id }));
		expect(view!.recipients.map((r) => [r.key, r.status, r.errorCode])).toEqual([
			[ALICE, "sent", null],
			[BOB, "failed", "MessagesDisabled"],
			["handle:carol.test", "failed", "UNRESOLVED_HANDLE"],
		]);
	});

	it("stops (retryable) when the PDS can't resolve handles right now", async () => {
		const p = pds();
		const fetch: Fetch = async (url, init) =>
			url.includes("resolveHandle") ? new Response("down", { status: 503 }) : p.fetch(url, init);
		const s = setup({ fetch });
		await seed(s);
		const res = await s.broadcasts.send(s.ctx({ channel: "dm", audience: "invited", extras: [], body: "Hi" }));
		expect(res.run).toEqual({ sent: 2, failed: 0, stopped: "HTTP_503" });
	});

	it("sends one DM per account when a handle row and a DID extra are the same person", async () => {
		const p = pds({ handles: { "carol.test": CAROL } });
		const s = setup({ fetch: p.fetch });
		await seed(s);
		const res = await s.broadcasts.send(s.ctx({ channel: "dm", audience: "no_response", extras: [CAROL], body: "Hi" }));
		expect(p.sent.map((m) => m.convoId)).toEqual([`convo-${CAROL}`]);
		expect(res.run).toEqual({ sent: 1, failed: 1, stopped: null });
		const { broadcast } = await s.broadcasts.get(s.ctx({ id: res.id }));
		expect(broadcast.recipients.map((r) => [r.key, r.status, r.errorCode])).toEqual([
			["handle:carol.test", "sent", null],
			[CAROL, "failed", "DUPLICATE"],
		]);
	});

	it("refuses to snapshot when sign-in fails", async () => {
		const p = pds({ session: 401 });
		const s = setup({ fetch: p.fetch });
		await seed(s);
		await expect(s.broadcasts.send(s.ctx({ channel: "dm", audience: "invited", extras: [], body: "Hi" }))).rejects.toMatchObject({
			status: 502,
			message: expect.stringContaining("AuthenticationRequired"),
		});
		expect((await s.broadcasts.list(s.ctx({}))).broadcasts).toEqual([]);
	});

	it("checks DM length and configuration", async () => {
		const s = setup({ fetch: pds().fetch });
		await seed(s);
		await expect(
			s.broadcasts.send(s.ctx({ channel: "dm", audience: "invited", extras: [], body: "x".repeat(1001) })),
		).rejects.toMatchObject({ status: 400, message: expect.stringContaining("1000") });
		const off = setup({ dm: false });
		await expect(off.broadcasts.send(off.ctx({ channel: "dm", audience: "invited", extras: [], body: "Hi" }))).rejects.toMatchObject({
			status: 503,
		});
	});

	it("test-sends to a handle", async () => {
		const p = pds({ handles: { "me.test": CAROL } });
		const s = setup({ fetch: p.fetch });
		expect(await s.broadcasts.test(s.ctx({ channel: "dm", to: "@me.test", body: "Hi" }))).toEqual({ message: "Test DM sent to @me.test." });
		expect(p.sent).toEqual([{ convoId: `convo-${CAROL}`, text: "Hi" }]);
		await expect(s.broadcasts.test(s.ctx({ channel: "dm", to: "ghost.test", body: "Hi" }))).rejects.toMatchObject({ status: 400 });
	});
});

describe("broadcasts/retry", () => {
	it("404s an unknown broadcast and 409s while a run holds it", async () => {
		const s = setup();
		await seed(s);
		await expect(s.broadcasts.retry(s.ctx({ id: "nope" }))).rejects.toMatchObject({ status: 404 });

		s.email.send.mockImplementationOnce(async () => {
			throw new Error("down");
		});
		const first = await s.broadcasts.send(s.ctx({ channel: "email", audience: "confirmed", extras: [], subject: "S", body: "B" }));
		// Simulate a run that is still in progress elsewhere.
		await s.storage.broadcasts.put(first.id, {
			...(await s.storage.broadcasts.get(first.id))!,
			runId: "other-run",
			runHeartbeatAt: new Date("2026-12-05T10:00:00Z").toISOString(),
		});
		await expect(s.broadcasts.retry(s.ctx({ id: first.id }))).rejects.toMatchObject({ status: 409 });
		s.tick(11 * 60 * 1000);
		expect((await s.broadcasts.retry(s.ctx({ id: first.id }))).run.sent).toBe(1);
	});
});
