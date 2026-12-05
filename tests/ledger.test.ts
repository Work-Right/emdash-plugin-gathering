import { describe, expect, it, vi } from "vitest";

import type { Recipient } from "../src/broadcasts/audiences.js";
import {
	claimRun,
	createBroadcast,
	getBroadcast,
	listBroadcasts,
	markRecipient,
	RUN_LEASE_MS,
	releaseRun,
	runBroadcast,
	unsentRecipients,
} from "../src/broadcasts/ledger.js";
import type { SendResult } from "../src/messaging/result.js";
import type { Broadcast, BroadcastRecipient } from "../src/storage.js";
import { createFakeCollection } from "./fake-storage.js";

const T0 = new Date("2026-12-05T10:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

function colls() {
	return {
		broadcasts: createFakeCollection<Broadcast>(),
		broadcastRecipients: createFakeCollection<BroadcastRecipient>(),
	};
}

const rcpt = (n: number): Recipient => ({ key: `did:plc:${n}`, did: `did:plc:${n}`, handle: `p${n}.test`, email: `p${n}@example.com` });

const input = (recipients: Recipient[]) => ({
	channel: "email" as const,
	subject: "Hi",
	body: "Body",
	audience: "confirmed" as const,
	extras: [],
	sentBy: "admin",
	recipients,
});

describe("createBroadcast", () => {
	it("snapshots one pending row per recipient, in order, and holds the run", async () => {
		const c = colls();
		const { id, run } = await createBroadcast(c, input([rcpt(2), rcpt(1)]), T0);
		expect(await getBroadcast(c.broadcasts, id)).toMatchObject({
			channel: "email",
			recipientCount: 2,
			createdAt: T0.toISOString(),
			runStartedAt: run,
		});
		const rows = await unsentRecipients(c.broadcastRecipients, id);
		expect(rows.map((r) => [r.key, r.order, r.status])).toEqual([
			["did:plc:2", 0, "pending"],
			["did:plc:1", 1, "pending"],
		]);
	});

	it("pages through more than 100 recipients", async () => {
		const c = colls();
		const many = Array.from({ length: 130 }, (_, i) => rcpt(i));
		const { id } = await createBroadcast(c, input(many), T0);
		const rows = await unsentRecipients(c.broadcastRecipients, id);
		expect(rows).toHaveLength(130);
		expect(rows.map((r) => r.order)).toEqual([...Array(130).keys()]);
	});
});

describe("markRecipient", () => {
	it("records sent, hard-failed and retryable outcomes", async () => {
		const c = colls();
		const { id } = await createBroadcast(c, input([rcpt(1), rcpt(2), rcpt(3)]), T0);
		const [r1, r2, r3] = await unsentRecipients(c.broadcastRecipients, id);
		const at = later(1000).toISOString();
		await markRecipient(c.broadcastRecipients, r1!, { ok: true, messageId: "m1" }, at);
		await markRecipient(c.broadcastRecipients, r2!, { ok: false, code: "REJECTED", retryable: false, detail: "no" }, at);
		await markRecipient(c.broadcastRecipients, r3!, { ok: false, code: "RATE_LIMITED", retryable: true }, at);

		const unsent = await unsentRecipients(c.broadcastRecipients, id);
		expect(unsent.map((r) => [r.key, r.status, r.errorCode, r.detail])).toEqual([
			["did:plc:2", "failed", "REJECTED", "no"],
			["did:plc:3", "pending", "RATE_LIMITED", null],
		]);
		await markRecipient(c.broadcastRecipients, unsent[1]!, { ok: true, messageId: null }, at);
		const [view] = await listBroadcasts(c);
		expect(view!.counts).toEqual({ pending: 0, sent: 2, failed: 1 });
		expect(view!.recipients.find((r) => r.key === "did:plc:3")).toMatchObject({ status: "sent", errorCode: null, updatedAt: at });
	});
});

describe("runBroadcast", () => {
	const ok: SendResult = { ok: true, messageId: null };
	const hard: SendResult = { ok: false, code: "REJECTED", retryable: false };
	const soft: SendResult = { ok: false, code: "RATE_LIMITED", retryable: true };

	it("walks the list, skipping hard failures and stopping at the first retryable one", async () => {
		const rows = [1, 2, 3, 4].map((n) => ({ key: String(n) }));
		const outcomes = [ok, hard, soft, ok];
		const send = vi.fn(async (_r: { key: string }) => outcomes.shift()!);
		const mark = vi.fn(async () => {});
		expect(await runBroadcast(rows, send, mark)).toEqual({ sent: 1, failed: 1, stopped: "RATE_LIMITED" });
		expect(send).toHaveBeenCalledTimes(3);
		expect(mark).toHaveBeenCalledTimes(3);
	});

	it("resumes from the stop point against the ledger", async () => {
		const c = colls();
		const { id } = await createBroadcast(c, input([rcpt(1), rcpt(2), rcpt(3)]), T0);
		const mark = (row: BroadcastRecipient, res: SendResult) => markRecipient(c.broadcastRecipients, row, res, T0.toISOString());
		const first = [ok, soft];
		await runBroadcast(await unsentRecipients(c.broadcastRecipients, id), async () => first.shift()!, mark);
		const sentTo: string[] = [];
		const second = await runBroadcast(
			await unsentRecipients(c.broadcastRecipients, id),
			async (r) => {
				sentTo.push(r.key);
				return ok;
			},
			mark,
		);
		expect(sentTo).toEqual(["did:plc:2", "did:plc:3"]);
		expect(second).toEqual({ sent: 2, failed: 0, stopped: null });
	});
});

describe("run lease", () => {
	it("refuses a second run while one holds the lease, until release or expiry", async () => {
		const c = colls();
		const { id, run } = await createBroadcast(c, input([rcpt(1)]), T0);
		expect(await claimRun(c.broadcasts, id, later(1000))).toEqual({ ok: false, reason: "busy" });
		await releaseRun(c.broadcasts, id, run);
		const claimed = await claimRun(c.broadcasts, id, later(2000));
		expect(claimed).toEqual({ ok: true, run: later(2000).toISOString() });
		expect(await claimRun(c.broadcasts, id, later(2000 + RUN_LEASE_MS + 1))).toMatchObject({ ok: true });
		expect(await claimRun(c.broadcasts, "nope", T0)).toEqual({ ok: false, reason: "missing" });
	});

	it("release only clears its own claim", async () => {
		const c = colls();
		const { id, run } = await createBroadcast(c, input([rcpt(1)]), T0);
		const taken = await claimRun(c.broadcasts, id, later(RUN_LEASE_MS + 1));
		expect(taken.ok).toBe(true);
		await releaseRun(c.broadcasts, id, run);
		expect((await getBroadcast(c.broadcasts, id))!.runStartedAt).toBe(later(RUN_LEASE_MS + 1).toISOString());
	});
});

describe("listBroadcasts", () => {
	it("is newest first with recipients and counts", async () => {
		const c = colls();
		const a = await createBroadcast(c, input([rcpt(1)]), T0);
		const b = await createBroadcast(c, { ...input([rcpt(1), rcpt(2)]), channel: "dm", subject: "" }, later(5000));
		const list = await listBroadcasts(c);
		expect(list.map((v) => v.id)).toEqual([b.id, a.id]);
		expect(list[0]).toMatchObject({ channel: "dm", counts: { pending: 2, sent: 0, failed: 0 } });
		expect(list[0]!.recipients).toHaveLength(2);
	});
});
