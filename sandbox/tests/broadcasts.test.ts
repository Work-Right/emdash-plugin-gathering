import type { SandboxedPlugin } from "emdash/plugin";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACTIVE_FORM_KEY } from "../../src/forms/store.js";
import type { BroadcastRecipient, StoredForm } from "../../src/storage.js";
import { MAX_PEOPLE, UNCONFIRMED } from "../src/broadcasts.js";
import plugin from "../src/plugin.js";
import { counting, MAX_CALLS, on, reset, type Screen, world } from "./screen.js";

/** Sending in batches, run the way EmDash runs scheduled tasks. No test here can reach a real person. */

const cron = (plugin as SandboxedPlugin).hooks!.cron as { timeout: number; handler: (event: unknown, ctx: never) => Promise<void> };
const did = (i: number) => `did:plc:${String(i).padStart(24, "a")}`;

/** Everything delivered, in order: an address, or an account's DID. */
let delivered: string[];
/** Decides what happens to one delivery: nothing (it arrives), or a throw. */
let onEmail: (to: string) => void;
let onDm: (to: string) => Response | undefined;
/** What the DM account's server says a handle is. */
let resolves: Record<string, string>;
let signIns: number;
/** What signing in to the DM account answers. */
let onSignIn: () => Response;

beforeEach(() => {
	const w = reset();
	delivered = [];
	resolves = {};
	signIns = 0;
	onSignIn = () => Response.json({ did: "did:plc:sender", accessJwt: "very-secret-token" });
	vi.useFakeTimers({ toFake: ["Date"] });
	onEmail = () => {};
	onDm = () => undefined;
	w.settings = { dmHandle: "events.example", dmAppPassword: "abcd-efgh-ijkl-mnop" };
	w.email = {
		async send({ to }) {
			onEmail(to);
			delivered.push(to);
		},
	};
	w.fetch = async (url, init) => {
		const u = new URL(url);
		expect(u.host).toBe("bsky.social");
		const method = u.pathname.replace("/xrpc/", "");
		if (method === "com.atproto.server.createSession") {
			signIns++;
			return onSignIn();
		}
		if (method === "com.atproto.identity.resolveHandle") {
			const found = resolves[u.searchParams.get("handle")!];
			return found ? Response.json({ did: found }) : Response.json({ error: "InvalidRequest" }, { status: 400 });
		}
		if (method === "chat.bsky.convo.getConvoForMembers") return Response.json({ convo: { id: u.searchParams.get("members") } });
		expect(method).toBe("chat.bsky.convo.sendMessage");
		const to = (JSON.parse(String(init!.body)) as { convoId: string }).convoId;
		const refused = onDm(to);
		if (refused) return refused;
		delivered.push(to);
		return Response.json({ id: `m${delivered.length}` });
	};
});

/** Run every task as it falls due, retrying one that throws as EmDash does. Returns the number of runs. */
async function runTasks(run: (data: unknown) => Promise<void> = batch): Promise<number> {
	let runs = 0;
	while (world.tasks.size) {
		const [name, task] = [...world.tasks].sort((a, b) => a[1].at.localeCompare(b[1].at))[0]!;
		time.now = Math.max(time.now, Date.parse(task.at));
		if (++runs > 500) throw new Error("the batches never end");
		try {
			await run(task.data);
			world.tasks.delete(name);
		} catch {
			const retries = task.data.__emdash?.retryCount ?? 0;
			if (retries >= 5) world.tasks.delete(name);
			else world.tasks.set(name, { at: new Date(time.now + 60_000 * 2 ** retries).toISOString(), data: { ...task.data, __emdash: { retryCount: retries + 1 } } });
		}
	}
	time.now += 1000;
	return runs;
}

/** The time everywhere: it stands still unless a test moves it. */
const time = {
	get now() {
		return Date.now();
	},
	set now(ms: number) {
		vi.setSystemTime(ms);
	},
};

/** One scheduled batch, within Cloudflare's limits. */
async function batch(data: unknown, around?: (call: () => unknown) => unknown) {
	const made: string[] = [];
	await cron.handler({ name: "t", data, scheduledAt: "t" }, counting(world.ctx() as Record<string, any>, made, around) as never);
	expect(made.length, made.join(" ")).toBeLessThanOrEqual(MAX_CALLS);
}

async function invite(n: number, over: (i: number) => object = () => ({})) {
	for (let i = 0; i < n; i++) await world.storage.invites.put(`allow:${i}`, { kind: "allow", handle: null, did: did(i), createdAt: "t", ...over(i) });
}

/** Write and send a message through the page. */
async function sendMessage(values: Record<string, unknown> = {}): Promise<Screen> {
	const s = await (await on("/broadcasts")).press("New broadcast");
	await s.submit("review", { channel: "email", audience: "nobody", subject: "Hi", body: "Hello", ...values });
	expect(s.problem).toBeUndefined();
	const send = s.buttons().find((b) => b.startsWith("Send to"))!;
	return s.press(send);
}
const addresses = (n: number) => Array.from({ length: n }, (_, i) => `g${i}@example.com`);
const rows = async (): Promise<BroadcastRecipient[]> =>
	(await world.storage.broadcastRecipients.query({ orderBy: { order: "asc" }, limit: 100 })).items.map((i) => i.data).filter((r) => !r.broadcastId.startsWith("reached:"));
const statuses = async () => (await rows()).map((r) => r.errorCode ?? r.status);
const refresh = (s: Screen) => s.press("Refresh");

afterEach(() => void vi.useRealTimers());

describe("sending", () => {
	it("sends only from scheduled batches, to everyone once, and says when it's done", async () => {
		const s = await sendMessage({ extras: addresses(30).join("\n") });
		expect(s.toast?.message).toMatch(/^Sending to 30 people/);
		expect(delivered).toEqual([]);
		expect(s.text).toContain("Sending. A few people");
		expect(s.has("Retry")).toBe(false);
		expect(await runTasks()).toBeGreaterThan(3);
		expect(delivered).toEqual(addresses(30));
		await refresh(s);
		expect(s.text).toContain("Finished.");
		expect(s.text).toContain('{"label":"Sent","value":30},{"label":"Failed","value":0},{"label":"Not yet","value":0}');
	});

	it("goes on past more bad addresses than fit in a batch, and Retry tries each once more", async () => {
		let tried = 0;
		onEmail = (to) => {
			if (Number(to.slice(1, to.indexOf("@"))) < 25) {
				tried++;
				throw Object.assign(new Error("no such mailbox"), { code: "BAD", retryable: false });
			}
		};
		const s = await sendMessage({ extras: addresses(35).join("\n") });
		await runTasks();
		expect(delivered).toEqual(addresses(35).slice(25));
		expect(tried).toBe(25);
		await refresh(s);
		await s.press("Retry");
		await runTasks();
		expect(tried).toBe(50);
		expect(delivered).toHaveLength(10);
	});

	it("stops at the first sign of trouble, and Retry carries on without repeating anyone", async () => {
		let down = true;
		onEmail = (to) => {
			if (down && to === "g12@example.com") throw new Error("rate limited");
		};
		const s = await sendMessage({ extras: addresses(20).join("\n") });
		await runTasks();
		expect(delivered).toHaveLength(12);
		await refresh(s);
		expect(s.text).toContain("Stopped at SEND_FAILED");
		down = false;
		await s.press("Retry");
		await s.press("Refresh");
		expect(s.has("Retry")).toBe(false);
		await runTasks();
		expect(delivered).toEqual(addresses(20));
	});

	it("starts no send late in a batch", async () => {
		onEmail = () => void (time.now += 6000);
		await sendMessage({ extras: addresses(8).join("\n") });
		const [task] = [...world.tasks.values()];
		time.now = Date.parse(task!.at);
		world.tasks.clear();
		await batch(task!.data);
		expect(delivered).toHaveLength(3);
		expect(cron.timeout).toBe(30_000);
		await runTasks();
		expect(delivered).toEqual(addresses(8));
	});
});

describe("two runs at once", () => {
	it("lets only one send, whether they overlap or one was scheduled twice", async () => {
		await sendMessage({ extras: addresses(6).join("\n") });
		const [task] = [...world.tasks.values()];
		world.tasks.clear();
		const results = await Promise.allSettled([1, 2, 3].map(() => cron.handler({ name: "t", data: task!.data, scheduledAt: "t" }, counting(world.ctx() as Record<string, any>, []) as never)));
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		await batch(task!.data);
		await runTasks();
		expect(delivered).toEqual(addresses(6));
	});

	it.each([false, true])("doesn't send after a lookup that outlasted the run (another took over: %s)", async (takenOver) => {
		await invite(2, (i) => (i ? { did: null, handle: "slow.example" } : {}));
		resolves = { "slow.example": did(1) };
		await sendMessage({ channel: "dm", audience: "invited" });
		const { fetch } = world;
		let slow = true;
		world.fetch = async (url, init) => {
			if (slow && url.includes("resolveHandle")) {
				slow = false;
				time.now += 11 * 60_000;
				if (takenOver) await batch(task!.data);
			}
			return fetch!(url, init);
		};
		const [task] = [...world.tasks.values()];
		time.now = Date.parse(task!.at);
		world.tasks.clear();
		await batch(task!.data);
		expect(delivered).toEqual(takenOver ? [did(0), did(1)] : [did(0)]);
		// Whoever took over carries on, not this one.
		expect(world.tasks.size).toBe(takenOver ? 0 : 1);
		await runTasks();
		expect(delivered).toEqual([did(0), did(1)]);
		expect(await statuses()).toEqual(["sent", "sent"]);
	});
});

it("keeps the broadcast for Retry when the site can't schedule it", async () => {
	const { ctx } = world;
	world.ctx = () => ({ ...ctx.call(world), cron: { schedule: async () => Promise.reject(new Error("no")) } });
	const s = await (await on("/broadcasts")).press("New broadcast");
	await s.submit("review", { audience: "nobody", extras: "a@example.com", subject: "Hi", body: "Hello" });
	await s.press("Send to 1 person");
	expect(s.problem).toMatch(/press Retry/);
	world.ctx = ctx;
	const list = await (await on("/broadcasts")).press("Open");
	await list.press("Retry");
	await runTasks();
	expect(delivered).toEqual(["a@example.com"]);
});

describe("a run that dies", () => {
	/** Stop the sandbox at one call, just before or just after it takes effect. Every later call fails too. */
	async function dyingAt(at: number, after: boolean) {
		let calls = 0;
		let dead = false;
		await runTasks((data) =>
			batch(data, async (call) => {
				if (dead) throw new Error("dead");
				if (++calls !== at) return call();
				dead = true;
				if (after) await call();
				throw new Error("dead");
			}).finally(() => (dead = false)),
		);
		return calls >= at;
	}

	const people = 11;
	it.each(["email", "dm"] as const)("never sends twice by %s, whichever call it dies at", async (channel) => {
		let reached = 0;
		for (let at = 1; ; at++) {
			let ran = true;
			for (const after of [false, true]) {
				const { settings, email, fetch } = world;
				Object.assign(reset(), { settings, email, fetch });
				delivered = [];
				if (channel === "email") await sendMessage({ extras: addresses(people).join("\n") });
				else {
					// Half known only by handle.
					await invite(people, (i) => (i % 2 ? { did: null, handle: `g${i}.example` } : {}));
					world.handles = {};
					for (let i = 1; i < people; i += 2) resolves[`g${i}.example`] = did(i);
					await sendMessage({ channel: "dm", audience: "invited" });
				}
				ran = await dyingAt(at, after);
				const where = `call ${at}, ${after ? "after" : "before"}`;
				expect(new Set(delivered).size, where).toBe(delivered.length);
				const uncertain = (await rows()).filter((r) => r.errorCode === UNCONFIRMED);
				expect(uncertain.length, where).toBeLessThanOrEqual(1);
				// Everyone else was reached: the run picked itself up.
				expect((await rows()).filter((r) => r.status === "sent").length, where).toBe(people - uncertain.length);
				expect(delivered.length, where).toBeGreaterThanOrEqual(people - uncertain.length);
				if (uncertain.length) reached++;

				// Retry leaves the uncertain one alone.
				const s = await (await on("/broadcasts")).press("Open");
				const already = delivered.length;
				if (uncertain.length) {
					await s.press("Retry");
					await runTasks();
					expect(delivered.length, where).toBe(already);
				}
			}
			if (!ran) break;
		}
		expect(reached).toBeGreaterThan(people);
	});

	it("shows who may have it, and sends again only when asked, only to them", async () => {
		await sendMessage({ extras: addresses(20).join("\n") });
		let dead = false;
		onEmail = (to) => {
			if (to === "g3@example.com" && !dead) {
				dead = true;
				delivered.push(to);
				throw new Error("dead");
			}
		};
		await runTasks((data) =>
			batch(data, async (call) => {
				if (dead && delivered.length === 4) throw new Error("dead");
				try {
					return await call();
				} finally {
					if (dead && delivered.length === 4) throw new Error("dead");
				}
			}).finally(() => delivered.length === 4 && delivered.push("—")),
		);
		const s = await (await on("/broadcasts")).press("Open");
		expect(s.rows.find((r) => r.who === "g3@example.com")).toMatchObject({ status: "May have arrived", why: "The send was interrupted, so this may have arrived." });
		const before = delivered.length;
		await s.press("Send again");
		await runTasks();
		expect(delivered.slice(before)).toEqual(["g3@example.com"]);
		await refresh(s);
		expect(s.text).toContain('{"label":"Sent","value":20}');
	});

	it("shows as stalled when nothing picks it up, and can be retried", async () => {
		const s = await sendMessage({ extras: addresses(5).join("\n") });
		world.tasks.clear();
		const [{ id, data }] = (await world.storage.broadcasts.query({})).items as [{ id: string; data: any }];
		await world.storage.broadcasts.put(id, { ...data, batchAt: "2020-01-01T00:00:00.000Z", createdAt: "2020-01-01T00:00:00.000Z" });
		await refresh(s);
		expect(s.text).toContain("Check that the site's scheduled tasks are running");
		await s.press("Retry");
		await runTasks();
		expect(delivered).toEqual(addresses(5));
	});

	it("says when saving the list was cut short", async () => {
		const s = await sendMessage({ extras: addresses(5).join("\n") });
		await runTasks();
		const [{ id }] = (await world.storage.broadcastRecipients.query({ orderBy: { order: "desc" } })).items as unknown as [{ id: string }];
		await world.storage.broadcastRecipients.delete(id);
		await refresh(s);
		expect(s.text).toContain("1 person isn't on the list");
	});
});

describe("DMs", () => {
	it("reaches an account once, however many ways it was invited", async () => {
		// By DID; by its current handle; by two old handles only its server still knows.
		await invite(4, (i) => [{}, { did: null, handle: "now.example" }, { did: null, handle: "old.example" }, { did: null, handle: "older.example" }][i]!);
		await invite(1);
		for (let i = 0; i < 8; i++) await world.storage.invites.put(`late:${i}`, { kind: "latePass", handle: null, did: did(100 + i), createdAt: "t" });
		await world.storage.invites.put("allow:a", { kind: "allow", handle: "alias.example", did: null, createdAt: "t" });
		await world.storage.invites.put("allow:z", { kind: "allow", handle: "zalias.example", did: null, createdAt: "t" });
		resolves = { "now.example": did(0), "old.example": did(0), "older.example": did(0), "alias.example": did(50), "zalias.example": did(50) };
		await sendMessage({ channel: "dm", audience: "invited" });
		await runTasks();
		expect(delivered.filter((d) => d === did(0))).toHaveLength(1);
		expect(delivered.filter((d) => d === did(50))).toHaveLength(1);
		expect((await statuses()).filter((s) => s === "DUPLICATE")).toHaveLength(4);
	});

	it("treats a send with no clear answer as one that may have arrived", async () => {
		await invite(3);
		onDm = (to) => {
			if (to !== did(1)) return undefined;
			delivered.push(to);
			return Response.json({ error: "UpstreamTimeout" }, { status: 504 });
		};
		const s = await sendMessage({ channel: "dm", audience: "invited" });
		await runTasks();
		expect(await statuses()).toEqual(["sent", UNCONFIRMED, "pending"]);
		await refresh(s);
		onDm = () => undefined;
		// One person again, not everyone still waiting.
		await s.press("Send again");
		await runTasks();
		expect(delivered).toEqual([did(0), did(1), did(1)]);
		await refresh(s);
		await s.press("Retry");
		await runTasks();
		expect(delivered).toEqual([did(0), did(1), did(1), did(2)]);
	});

	it("marks people who don't take DMs as failed, and goes on", async () => {
		await invite(6);
		onDm = (to) => (to === did(2) ? Response.json({ error: "MessagesDisabled" }, { status: 400 }) : undefined);
		await sendMessage({ channel: "dm", audience: "invited" });
		await runTasks();
		expect(await statuses()).toEqual(["sent", "sent", "MessagesDisabled", "sent", "sent", "sent"]);
	});

	it("saves nothing when the DM account can't sign in", async () => {
		await invite(2);
		const { fetch } = world;
		world.fetch = async (url, init) => (url.endsWith("createSession") ? Response.json({ error: "AuthenticationRequired" }, { status: 401 }) : fetch!(url, init));
		const s = await sendMessage({ channel: "dm", audience: "invited" });
		expect(s.problem).toMatch(/Couldn't sign in to the DM account/);
		expect(await world.storage.broadcasts.count()).toBe(0);
		expect(world.tasks.size).toBe(0);
	});
});

describe("when a service doesn't answer", () => {
	const never = new Promise<never>(() => {});
	/** Time passes only while something hangs. */
	beforeEach(() => {
		const real = setTimeout;
		vi.stubGlobal("setTimeout", (run: () => void, ms: number) =>
			real(() => {
				time.now += ms;
				run();
			}, 40),
		);
	});
	afterEach(() => void vi.unstubAllGlobals());
	const hang = (method: string, times = Infinity) => {
		const { fetch } = world;
		world.fetch = (url, init) => (url.includes(method) && times-- > 0 ? never : fetch!(url, init));
	};

	it("goes on without the appview", async () => {
		await invite(3, (i) => ({ did: null, handle: `g${i}.example` }));
		resolves = Object.fromEntries([0, 1, 2].map((i) => [`g${i}.example`, did(i)]));
		await sendMessage({ channel: "dm", audience: "invited" });
		const { ctx } = world;
		world.ctx = () => {
			const base = ctx.call(world) as any;
			return { ...base, http: { fetch: (url: string, init: RequestInit) => (url.includes("public.api.bsky.app") ? never : base.http.fetch(url, init)) } };
		};
		await runTasks();
		expect(delivered).toEqual([did(0), did(1), did(2)]);
	});

	it("stops, with that person still waiting, when nothing can have been sent", async () => {
		await invite(2);
		await sendMessage({ channel: "dm", audience: "invited" });
		hang("getConvoForMembers", 1);
		await runTasks();
		expect(await statuses()).toEqual(["NETWORK", "pending"]);
		expect((await rows())[0]).toMatchObject({ status: "pending", attempts: 1 });
		expect((await on("/broadcasts")).rows[0].status).toBe("Stopped");
	});

	it.each(["dm", "email"] as const)("stops, with that person marked, when a %s may have been sent", async (channel) => {
		await invite(2);
		await sendMessage(channel === "dm" ? { channel, audience: "invited" } : { extras: addresses(2).join("\n") });
		if (channel === "dm") hang("sendMessage", 1);
		else world.email = { send: () => never };
		await runTasks();
		expect(await statuses()).toEqual([UNCONFIRMED, "pending"]);
		expect((await on("/broadcasts")).rows[0].status).toBe("Stopped");
	});

	it("doesn't go round forever without reaching anyone", async () => {
		await invite(1, () => ({ did: null, handle: "slow.example" }));
		await sendMessage({ channel: "dm", audience: "invited" });
		await world.kv.set("state:dmSession", null);
		const { fetch } = world;
		world.fetch = (url, init) => {
			time.now += 9000;
			return fetch!(url, init);
		};
		resolves = {};
		const { ctx } = world;
		world.ctx = () => {
			const base = ctx.call(world) as any;
			return { ...base, http: { fetch: (url: string, init: RequestInit) => ((time.now += 7000), base.http.fetch(url, init)) } };
		};
		expect(await runTasks()).toBe(6);
		expect((await on("/broadcasts")).rows[0].status).toBe("Stopped");
		expect(await statuses()).toEqual(["pending"]);
	});
});

describe("the DM account's session", () => {
	it("is reused between batches, and never saved readable", async () => {
		await invite(20);
		await sendMessage({ channel: "dm", audience: "invited" });
		expect(signIns).toBe(1);
		expect(JSON.stringify(await world.kv.list(""))).not.toContain("secret");
		expect(await world.kv.get("state:dmSession")).toBeTruthy();
		await runTasks();
		expect(delivered).toHaveLength(20);
		expect(signIns).toBe(1);
	});

	it("is replaced when the password changes, when it's old, and after Bluesky refuses it", async () => {
		await invite(1);
		const again = async () => {
			await sendMessage({ channel: "dm", audience: "invited", body: `Hello ${Math.random()}` });
			signIns = 0;
		};
		await again();
		world.settings.dmAppPassword = "zzzz-yyyy-xxxx-wwww";
		await runTasks();
		expect(signIns).toBe(1);
		await again();
		time.now = Date.now() + 61 * 60_000;
		await runTasks();
		expect(signIns).toBe(1);
		await again();
		onDm = () => Response.json({ error: "ExpiredToken" }, { status: 400 });
		await runTasks();
		expect(await world.kv.get("state:dmSession")).toBeNull();
	});

	it("rides out a sign-in problem that passes, and stops at one that doesn't", async () => {
		await invite(1);
		const signInFails = async (error: string, status: number, times = Infinity) => {
			await sendMessage({ channel: "dm", audience: "invited", body: `Hello ${Math.random()}` });
			await world.kv.set("state:dmSession", null);
			const { ok } = { ok: onSignIn };
			onSignIn = () => (times-- > 0 ? Response.json({ error }, { status }) : ok());
			const runs = await runTasks();
			onSignIn = ok;
			const page = await (await on("/broadcasts")).press("Open");
			return { runs, page };
		};
		expect((await signInFails("RateLimitExceeded", 429, 2)).runs).toBe(3);
		expect(delivered).toHaveLength(1);
		const limited = await signInFails("RateLimitExceeded", 429);
		expect(limited.runs).toBe(6);
		const refused = await signInFails("AuthenticationRequired", 401);
		expect(refused.runs).toBe(1);
		expect(refused.page.text).toContain("Bluesky refused the DM account");
		expect(delivered).toHaveLength(1);
	});
});

it.each(["No email provider is configured. Install one.", "Error: Email is not configured. No email provider is available."])("says so when the site can't send email, and uses up nobody's attempts: %s", async (message) => {
	onEmail = () => {
		throw new Error(message);
	};
	const s = await sendMessage({ extras: addresses(3).join("\n") });
	for (let i = 0; i < 4; i++) {
		await runTasks();
		await refresh(s);
		expect(s.text).toContain("this site has no email provider");
		expect((await rows()).map((r) => [r.status, r.attempts])).toEqual(Array(3).fill(["pending", 0]));
		await s.press("Retry");
	}
	onEmail = () => {};
	await runTasks();
	expect(delivered).toEqual(addresses(3));
});

describe("saved sessions", () => {
	it("aren't kept for a password someone chose, or after the run", async () => {
		await invite(9);
		world.settings.dmAppPassword = "correct horse";
		await sendMessage({ channel: "dm", audience: "invited" });
		expect(await world.kv.get("state:dmSession")).toBeNull();
		await runTasks();
		expect(delivered).toHaveLength(9);
		expect(signIns).toBeGreaterThan(2);
		world.settings.dmAppPassword = "abcd-efgh-ijkl-mnop";
		await sendMessage({ channel: "dm", audience: "invited", body: "Again" });
		expect(await world.kv.get("state:dmSession")).toBeTruthy();
		await runTasks();
		expect(await world.kv.get("state:dmSession")).toBeNull();
	});

	it("are replaced when refused partway, at no cost to the people waiting", async () => {
		await invite(8);
		await sendMessage({ channel: "dm", audience: "invited" });
		for (const r of await rows()) await world.storage.broadcastRecipients.put(`${r.broadcastId}:${r.key}`, { ...r, attempts: 2 });
		let good = true;
		onDm = () => (delivered.length === 2 && good ? ((good = false), Response.json({ error: "ExpiredToken" }, { status: 400 })) : undefined);
		await runTasks();
		expect(delivered).toEqual(Array.from({ length: 8 }, (_, i) => did(i)));
		expect(await statuses()).toEqual(Array(8).fill("sent"));
		expect(signIns).toBe(2);
	});
});

it("says at once when the app password doesn't allow DMs", async () => {
	await invite(2);
	onDm = () => Response.json({ error: "InvalidToken", message: "Bad token scope" }, { status: 400 });
	const s = await sendMessage({ channel: "dm", audience: "invited" });
	expect(await runTasks()).toBe(2);
	await refresh(s);
	expect(s.text).toContain("Allow access to your direct messages");
	expect((await rows()).map((r) => [r.status, r.attempts])).toEqual([["pending", 0], ["pending", 0]]);
});

describe("retrying", () => {
	it("leaves a run it replaced nothing to do", async () => {
		const s = await sendMessage({ extras: addresses(12).join("\n") });
		const [old] = [...world.tasks.values()];
		world.tasks.clear();
		time.now += 21 * 60_000;
		await refresh(s);
		await s.press("Retry");
		onEmail = () => {
			throw new Error("the old run sent something");
		};
		await batch(old!.data);
		expect(await world.storage.broadcasts.query({})).toMatchObject({ items: [{ data: { phase: "sending", runId: null, stopped: "STALLED" } }] });
		onEmail = () => {};
		await runTasks();
		expect(delivered).toEqual(addresses(12));
	});


	it("tries each person once, even when the retry itself dies and resumes", async () => {
		const tried: string[] = [];
		onEmail = (to) => {
			tried.push(to);
			if (to !== "g2@example.com") throw Object.assign(new Error("odd"), { retryable: false });
		};
		const s = await sendMessage({ extras: addresses(5).join("\n") });
		await runTasks();
		await refresh(s);
		await s.press("Retry");
		tried.length = 0;
		let calls = 0;
		await runTasks((data) => batch(data, (call) => (++calls === 9 ? Promise.reject(new Error("dead")) : call())));
		expect(calls).toBeGreaterThan(12);
		expect(new Set(tried).size).toBe(tried.length);
	});

	it("sends no DM it has no time to hear back about", async () => {
		await invite(2);
		await sendMessage({ channel: "dm", audience: "invited" });
		const { fetch } = world;
		let slow = true;
		const start = time.now;
		world.fetch = (url, init) => {
			if (slow && url.includes("getConvo")) {
				slow = false;
				time.now += 22_000;
			}
			// Posted, but the answer comes after the batch is over.
			if (url.includes("sendMessage") && !slow && time.now - start < 30_000 && time.now - start > 20_000) return fetch!(url, init).then(() => Promise.reject(new Error("too late")));
			return fetch!(url, init);
		};
		await runTasks();
		expect(delivered).toEqual([did(0), did(1)]);
		expect((await rows()).map((r) => [r.status, r.attempts])).toEqual([["sent", 1], ["sent", 1]]);
	});

	it("doesn't call a broken-off broadcast finished after sending to one person again", async () => {
		await sendMessage({ extras: addresses(12).join("\n") });
		const [task] = [...world.tasks.values()];
		time.now += 1000;
		await batch(task!.data);
		world.tasks.clear();
		const [{ id, data }] = (await world.storage.broadcastRecipients.query({ orderBy: { order: "asc" } })).items as [{ id: string; data: BroadcastRecipient }];
		await world.storage.broadcastRecipients.put(id, { ...data, status: "failed", errorCode: UNCONFIRMED });
		time.now += 21 * 60_000;
		const s = await (await on("/broadcasts")).press("Open");
		await s.press("Send again");
		await runTasks();
		await refresh(s);
		expect(s.text).toContain("Stopped partway.");
		await s.press("Retry");
		await runTasks();
		expect(delivered).toHaveLength(13);
		expect(new Set(delivered).size).toBe(12);
	});

	it("sends again to one person once, even when that dies after sending", async () => {
		await sendMessage({ extras: addresses(1).join("\n") });
		await runTasks();
		const [{ id, data }] = (await world.storage.broadcastRecipients.query({})).items as [{ id: string; data: BroadcastRecipient }];
		await world.storage.broadcastRecipients.put(id, { ...data, status: "failed", errorCode: UNCONFIRMED });
		const s = await (await on("/broadcasts")).press("Open");
		await s.press("Send again");
		let died = false;
		await runTasks((d) => {
			let dead = false;
			return batch(d, async (call) => {
				if (dead) throw new Error("dead");
				const result = await call();
				if (delivered.length === 2 && !died) {
					died = dead = true;
					throw new Error("dead");
				}
				return result;
			});
		});
		expect(await statuses()).toEqual([UNCONFIRMED]);
		expect(delivered).toHaveLength(2);
	});
});

describe("the page", () => {
	it("keeps the same message's id when it's reviewed again after a send that broke off", async () => {
		const s = await (await on("/broadcasts")).press("New broadcast");
		await s.submit("review", { audience: "nobody", extras: "a@example.com", subject: "Hi", body: "Hello" });
		const { set } = world.kv;
		world.kv.set = async (key, value) => (value === null ? Promise.reject(new Error("dead")) : set(key, value));
		await s.press("Send to 1 person");
		expect(s.problem).toBeDefined();
		world.kv.set = set;
		const again = await (await on("/broadcasts")).press("New broadcast");
		await again.submit("review");
		await again.press("Send to 1 person");
		expect(again.toast?.message).toBe("That broadcast was already sent.");
		await runTasks();
		expect(delivered).toEqual(["a@example.com"]);
	});

	it("sends one message once, however often Send is pressed", async () => {
		const s = await (await on("/broadcasts")).press("New broadcast");
		await s.submit("review", { audience: "nobody", extras: "a@example.com", subject: "Hi", body: "Hello" });
		const other = Object.assign(await on("/broadcasts"), { response: s.response });
		await s.press("Send to 1 person");
		await other.press("Send to 1 person");
		expect(other.toast?.message).toBe("That broadcast was already sent.");
		await runTasks();
		expect(delivered).toEqual(["a@example.com"]);
	});

	it("won't send a message, or to a list, that changed since the review", async () => {
		await invite(1);
		const s = await (await on("/broadcasts")).press("New broadcast");
		await s.submit("review", { channel: "dm", audience: "invited", body: "Hello" });
		await invite(2);
		await s.press("Send to 1 person");
		expect(s.problem).toMatch(/number of people/);
		const old = Object.assign(await on("/broadcasts"), { response: s.response });
		await s.press("Edit");
		expect(s.field("review", "body").initial_value).toBe("Hello");
		await s.submit("review", { body: "Changed" });
		await old.press("Send to 2 people");
		expect(old.problem).toMatch(/changed since you reviewed it/);
		expect(await world.storage.broadcasts.count()).toBe(0);
	});

	it("explains what's wrong with a message, and keeps it", async () => {
		const s = await (await on("/broadcasts")).press("New broadcast");
		await s.submit("review", { subject: "", body: "x" });
		expect(s.problem).toBe("Subject and body are both required.");
		await s.submit("review", { channel: "dm", body: "x".repeat(1001) });
		expect(s.problem).toMatch(/max out at 1000/);
		await s.submit("review", { subject: "s", body: "x", audience: "nobody", extras: "nope" });
		expect(s.problem).toMatch(/^Can't send to: nope/);
		expect(s.buttons().some((b) => b.startsWith("Send to"))).toBe(false);
	});

	it("sends a test to one address and records nothing", async () => {
		const s = await (await on("/broadcasts")).press("New broadcast");
		await s.submit("review", { audience: "nobody", extras: "a@example.com", subject: "Hi", body: "Hello" });
		await s.submit("test", { to: "me@example.com" });
		expect(s.toast?.message).toBe("Test sent to me@example.com.");
		expect(delivered).toEqual(["me@example.com"]);
		expect(await world.storage.broadcasts.count()).toBe(0);
	});

	it("stays within the limits for the biggest gathering it takes, and refuses a bigger one", async () => {
		const form = { name: "R", slug: "r", settings: {}, pages: [{ fields: [{ id: "e", type: "email", name: "email", label: "Email", required: false, width: "full" }] }], status: "active", version: 1 };
		await world.storage.forms.put("f1", form as unknown as StoredForm);
		await world.kv.set(ACTIVE_FORM_KEY, "f1");
		const long = "h".repeat(200);
		await invite(MAX_PEOPLE, (i) => ({ handle: `${long}${i}.example`, did: null }));
		await sendMessage({ channel: "dm", audience: "invited", body: "語".repeat(1000) });
		expect(await world.storage.broadcastRecipients.count()).toBe(MAX_PEOPLE);
		const s = await (await on("/broadcasts")).press("Open");
		expect(s.rows).toHaveLength(50);
		await s.press("Next page");
		expect(s.rows[0].who).not.toBe(undefined);

		await world.storage.invites.put("allow:more", { kind: "allow", handle: null, did: did(1), createdAt: "t" });
		const t = await (await on("/broadcasts")).press("New broadcast");
		expect(t.text).toContain(`up to ${MAX_PEOPLE}`);
		await t.submit("review", { channel: "dm", audience: "invited", body: "語".repeat(1000) });
		expect(t.problem).toContain(`up to ${MAX_PEOPLE}`);
	});

	it("still shows the message when a send to the biggest gathering is refused", async () => {
		await world.storage.forms.put("f1", { name: "R", slug: "r", settings: {}, pages: [], status: "active", version: 1 } as unknown as StoredForm);
		await world.kv.set(ACTIVE_FORM_KEY, "f1");
		await invite(MAX_PEOPLE);
		const s = await (await on("/broadcasts")).press("New broadcast");
		await s.submit("review", { channel: "dm", audience: "invited", body: "Hello" });
		onSignIn = () => Response.json({ error: "AuthenticationRequired" }, { status: 401 });
		await s.press(`Send to ${MAX_PEOPLE} people`);
		expect(s.problem).toMatch(/Couldn't sign in/);
		onSignIn = () => Response.json({ did: "did:plc:sender", accessJwt: "t" });
		const { ctx } = world;
		world.ctx = () => ({ ...ctx.call(world), cron: { schedule: async () => Promise.reject(new Error("no")) } });
		await s.press(`Send to ${MAX_PEOPLE} people`);
		expect(s.problem).toMatch(/press Retry/);
		expect(s.text).toContain("Hello");
	});

	it("says to press Send again when that couldn't be scheduled, and forgets it once it works", async () => {
		const s = await sendMessage({ extras: addresses(2).join("\n") });
		onEmail = (to) => {
			if (to === "g0@example.com") throw new Error("dead");
		};
		await runTasks();
		const [{ id, data }] = (await world.storage.broadcastRecipients.query({ orderBy: { order: "asc" } })).items as [{ id: string; data: BroadcastRecipient }];
		await world.storage.broadcastRecipients.put(id, { ...data, status: "failed", errorCode: UNCONFIRMED });
		onEmail = () => {};
		await refresh(s);
		await s.press("Retry");
		await runTasks();
		await refresh(s);
		const { ctx } = world;
		world.ctx = () => ({ ...ctx.call(world), cron: { schedule: async () => Promise.reject(new Error("no")) } });
		await s.press("Send again");
		expect(s.problem).toMatch(/Press Send again/);
		expect(s.text).toContain("Finished.");
		world.ctx = ctx;
		await s.press("Send again");
		await runTasks();
		expect(delivered).toEqual(["g1@example.com", "g0@example.com"]);
	});

	it("refuses extra people it couldn't show again", async () => {
		const s = await (await on("/broadcasts")).press("New broadcast");
		await s.submit("review", { audience: "nobody", extras: Array(100).fill("語".repeat(300)).join("\n"), subject: "Hi", body: "Hello" });
		expect(s.problem).toMatch(/at most 100 extra people/);
		expect((await on("/broadcasts")).problem).toBeUndefined();
	});

	it("shows a long email back without breaking the page", async () => {
		const s = await (await on("/broadcasts")).press("New broadcast");
		await s.submit("review", { audience: "nobody", extras: "a@example.com", subject: "語".repeat(300), body: "語".repeat(19_990) });
		expect(s.problem).toBeUndefined();
		await s.press("Edit");
		expect(s.problem).toBeUndefined();
		expect(world.logged).toEqual([]);
	});
});
