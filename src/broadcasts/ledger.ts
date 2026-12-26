import type { StorageCollection } from "emdash";

import type { SendResult } from "../messaging/result.js";
import { type Broadcast, type BroadcastRecipient, queryAll, type RecipientStatus } from "../storage.js";
import type { Recipient } from "./audiences.js";

/**
 * The broadcast ledger: each broadcast plus one row per recipient,
 * snapshotted when it is sent. A row's status is the record of what was
 * handed to the transport, so Retry sends only what is still unsent.
 * Ported from buildtreat's messaging/broadcasts.ts (D1) onto plugin storage.
 */

export interface LedgerCollections {
	broadcasts: StorageCollection<Broadcast>;
	broadcastRecipients: StorageCollection<BroadcastRecipient>;
}

/**
 * How long a run's lease outlives its last heartbeat. Runs renew it before
 * every send, so only a run that died (or stalled for this long) lets a
 * Retry in; a run that loses its lease stops before its next send.
 */
export const RUN_LEASE_MS = 10 * 60 * 1000;

export type ClaimResult = { ok: true; run: string } | { ok: false; reason: "busy" | "missing" };

export const rowId = (broadcastId: string, key: string) => `${broadcastId}:${key}`;

/**
 * Insert the broadcast (holding its run) and a pending row per recipient.
 * `id`, when given, is the caller's idempotency key: if a broadcast with
 * that id exists, nothing is written and the result is null.
 */
export async function createBroadcast(
	c: LedgerCollections,
	input: Pick<Broadcast, "channel" | "subject" | "body" | "audience" | "extras" | "sentBy"> & {
		recipients: Recipient[];
		id?: string;
	},
	now: Date,
): Promise<{ id: string; run: string } | null> {
	const { recipients, id: requested, ...fields } = input;
	const id = requested ?? crypto.randomUUID();
	const at = now.toISOString();
	const run = crypto.randomUUID();
	const created = await c.broadcasts.compareAndSet(id, null, {
		...fields,
		createdAt: at,
		recipientCount: recipients.length,
		runId: run,
		runHeartbeatAt: at,
	});
	if (!created.applied) return null;
	const rows = recipients.map((r, order): { id: string; data: BroadcastRecipient } => ({
		id: rowId(id, r.key),
		data: {
			key: r.key,
			did: r.did,
			handle: r.handle,
			email: r.email,
			broadcastId: id,
			order,
			status: "pending",
			attempts: 0,
			errorCode: null,
			detail: null,
			messageId: null,
			updatedAt: at,
		},
	}));
	try {
		await c.broadcastRecipients.putMany(rows);
	} catch (error) {
		// Don't leave a broadcast without its rows: it could never be retried,
		// and its requestId would be spent. Undo, then let the caller see why.
		await c.broadcastRecipients.deleteMany(rows.map((r) => r.id));
		await c.broadcasts.delete(id);
		throw error;
	}
	return { id, run };
}

/** Take the run for a retry. `run` identifies the claim for renew and release. */
export async function claimRun(coll: StorageCollection<Broadcast>, id: string, now: Date): Promise<ClaimResult> {
	const current = await coll.getVersioned(id);
	if (!current) return { ok: false, reason: "missing" };
	const beat = current.value.runId && current.value.runHeartbeatAt ? Date.parse(current.value.runHeartbeatAt) : Number.NaN;
	if (!Number.isNaN(beat) && now.getTime() - beat < RUN_LEASE_MS) return { ok: false, reason: "busy" };
	const run = crypto.randomUUID();
	const res = await coll.compareAndSet(id, current.revision, {
		...current.value,
		runId: run,
		runHeartbeatAt: now.toISOString(),
	});
	return res.applied ? { ok: true, run } : { ok: false, reason: "busy" };
}

/** Heartbeat. False when another run has taken the broadcast over. */
export async function renewRun(
	coll: StorageCollection<Broadcast>,
	id: string,
	run: string,
	now: Date,
): Promise<boolean> {
	const res = await coll.updateIf(id, { where: { runId: run }, set: { runHeartbeatAt: now.toISOString() } });
	return res.applied;
}

/** Give the run back, unless someone else has claimed it since. */
export async function releaseRun(coll: StorageCollection<Broadcast>, id: string, run: string): Promise<void> {
	await coll.updateIf(id, { where: { runId: run }, set: { runId: null, runHeartbeatAt: null } });
}

export async function getBroadcast(coll: StorageCollection<Broadcast>, id: string): Promise<Broadcast | null> {
	return coll.get(id);
}

/** The worklist: rows not yet handed to the transport (pending and failed), in order. */
export async function unsentRecipients(
	coll: StorageCollection<BroadcastRecipient>,
	broadcastId: string,
): Promise<BroadcastRecipient[]> {
	const rows = await queryAll(coll, {
		where: { broadcastId, status: { in: ["pending", "failed"] } },
		orderBy: { order: "asc" },
	});
	return rows.map((r) => r.data);
}

/**
 * A row with one outcome recorded. Success → sent. A hard failure → failed. A
 * retryable failure stays pending (the run stops there) with its code.
 */
export function settled(row: BroadcastRecipient, result: SendResult, now: string): BroadcastRecipient {
	const attempts = (row.attempts ?? 0) + 1;
	return result.ok
		? { ...row, attempts, status: "sent", errorCode: null, detail: null, messageId: result.messageId, updatedAt: now }
		: {
				...row,
				attempts,
				status: result.retryable ? "pending" : "failed",
				errorCode: result.code,
				detail: result.detail ?? null,
				updatedAt: now,
			};
}

/** Persist one outcome. */
export async function markRecipient(
	coll: StorageCollection<BroadcastRecipient>,
	row: BroadcastRecipient,
	result: SendResult,
	now: string,
): Promise<void> {
	await coll.put(rowId(row.broadcastId, row.key), settled(row, result, now));
}

/**
 * How many times one row may fail retryably before it stops holding up the
 * run. A provider that throws a plain Error for a permanently bad address
 * would otherwise stop every Retry at that row forever.
 */
export const MAX_ATTEMPTS = 3;

/**
 * From the last allowed attempt on, a retryable failure counts as a hard
 * one: the row is marked failed and the run moves on. Retry still tries
 * failed rows (once each), so a row given up on during a real outage goes
 * out once the outage is over.
 */
export function giveUpAfterAttempts(row: Pick<BroadcastRecipient, "attempts">, result: SendResult): SendResult {
	if (result.ok || !result.retryable || (row.attempts ?? 0) + 1 < MAX_ATTEMPTS) return result;
	const note = `gave up after ${MAX_ATTEMPTS} attempts`;
	return { ...result, retryable: false, detail: result.detail ? `${result.detail} (${note})` : note };
}

export interface BroadcastSummary extends Broadcast {
	id: string;
	counts: Record<RecipientStatus, number>;
}

export interface BroadcastView extends BroadcastSummary {
	recipients: BroadcastRecipient[];
}

async function statusCounts(
	coll: StorageCollection<BroadcastRecipient>,
	broadcastId: string,
): Promise<Record<RecipientStatus, number>> {
	const [pending, sent, failed] = await Promise.all(
		(["pending", "sent", "failed"] as const).map((status) => coll.count({ broadcastId, status })),
	);
	return { pending: pending!, sent: sent!, failed: failed! };
}

/** Every broadcast, newest first, with per-status counts (no recipient rows). */
export async function listBroadcasts(c: LedgerCollections): Promise<BroadcastSummary[]> {
	const broadcasts = await queryAll(c.broadcasts, { orderBy: { createdAt: "desc" } });
	return Promise.all(
		broadcasts.map(async ({ id, data }) => ({ ...data, id, counts: await statusCounts(c.broadcastRecipients, id) })),
	);
}

/** One broadcast with all of its rows, in send order. */
export async function getBroadcastView(c: LedgerCollections, id: string): Promise<BroadcastView | null> {
	const data = await c.broadcasts.get(id);
	if (!data) return null;
	const rows = await queryAll(c.broadcastRecipients, { where: { broadcastId: id }, orderBy: { order: "asc" } });
	return { ...data, id, counts: await statusCounts(c.broadcastRecipients, id), recipients: rows.map((r) => r.data) };
}

export interface BroadcastRunResult {
	sent: number;
	failed: number;
	/** Code of the retryable failure that halted the run; null if it finished. */
	stopped: string | null;
}

/**
 * Walk the worklist one at a time. Hard failures are recorded and skipped;
 * the first retryable failure (rate limit, relay or PDS trouble, expired
 * token) is recorded and ends the run, so Retry resumes from that row.
 * `canContinue` runs before each send (the lease heartbeat); when it says
 * no, the run stops as LEASE_LOST without touching the row, which now
 * belongs to whichever run took over.
 */
export async function runBroadcast<R>(
	worklist: R[],
	send: (row: R) => Promise<SendResult>,
	mark: (row: R, result: SendResult) => Promise<void>,
	canContinue: () => Promise<boolean> = async () => true,
): Promise<BroadcastRunResult> {
	let sent = 0;
	let failed = 0;
	for (const row of worklist) {
		if (!(await canContinue())) return { sent, failed, stopped: "LEASE_LOST" };
		const result = await send(row);
		await mark(row, result);
		if (result.ok) sent++;
		else if (result.retryable) return { sent, failed, stopped: result.code };
		else failed++;
	}
	return { sent, failed, stopped: null };
}
