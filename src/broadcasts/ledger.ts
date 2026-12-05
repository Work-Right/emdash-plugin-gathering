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
 * How long a send or retry holds a broadcast. A second run inside the
 * lease is refused, so a double click can't send twice; a run that died
 * without releasing stops blocking Retry once the lease runs out.
 */
export const RUN_LEASE_MS = 10 * 60 * 1000;

export type ClaimResult = { ok: true; run: string } | { ok: false; reason: "busy" | "missing" };

const rowId = (broadcastId: string, key: string) => `${broadcastId}:${key}`;

/** Insert the broadcast (holding its run) and a pending row per recipient. */
export async function createBroadcast(
	c: LedgerCollections,
	input: Pick<Broadcast, "channel" | "subject" | "body" | "audience" | "extras" | "sentBy"> & {
		recipients: Recipient[];
	},
	now: Date,
): Promise<{ id: string; run: string }> {
	const id = crypto.randomUUID();
	const at = now.toISOString();
	const { recipients, ...fields } = input;
	await c.broadcasts.put(id, { ...fields, createdAt: at, recipientCount: recipients.length, runStartedAt: at });
	await c.broadcastRecipients.putMany(
		recipients.map((r, order) => ({
			id: rowId(id, r.key),
			data: {
				key: r.key,
				did: r.did,
				handle: r.handle,
				email: r.email,
				broadcastId: id,
				order,
				status: "pending",
				errorCode: null,
				detail: null,
				messageId: null,
				updatedAt: at,
			},
		})),
	);
	return { id, run: at };
}

/** Take the run for a retry. `run` identifies the claim for `releaseRun`. */
export async function claimRun(
	coll: StorageCollection<Broadcast>,
	id: string,
	now: Date,
): Promise<ClaimResult> {
	const current = await coll.getVersioned(id);
	if (!current) return { ok: false, reason: "missing" };
	const held = current.value.runStartedAt ? Date.parse(current.value.runStartedAt) : Number.NaN;
	if (!Number.isNaN(held) && now.getTime() - held < RUN_LEASE_MS) return { ok: false, reason: "busy" };
	const run = now.toISOString();
	const res = await coll.compareAndSet(id, current.revision, { ...current.value, runStartedAt: run });
	return res.applied ? { ok: true, run } : { ok: false, reason: "busy" };
}

/** Give the run back, unless someone else has claimed it since. */
export async function releaseRun(coll: StorageCollection<Broadcast>, id: string, run: string): Promise<void> {
	await coll.updateIf(id, { where: { runStartedAt: run }, set: { runStartedAt: null } });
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
 * Persist one outcome. Success → sent. A hard failure → failed. A
 * retryable failure stays pending (the run stops there) with its code.
 */
export async function markRecipient(
	coll: StorageCollection<BroadcastRecipient>,
	row: BroadcastRecipient,
	result: SendResult,
	now: string,
): Promise<void> {
	const next: BroadcastRecipient = result.ok
		? { ...row, status: "sent", errorCode: null, detail: null, messageId: result.messageId, updatedAt: now }
		: {
				...row,
				status: result.retryable ? "pending" : "failed",
				errorCode: result.code,
				detail: result.detail ?? null,
				updatedAt: now,
			};
	await coll.put(rowId(row.broadcastId, row.key), next);
}

export interface BroadcastView extends Broadcast {
	id: string;
	counts: Record<RecipientStatus, number>;
	recipients: BroadcastRecipient[];
}

/** Every broadcast, newest first, with its rows and per-status counts. */
export async function listBroadcasts(c: LedgerCollections): Promise<BroadcastView[]> {
	const broadcasts = await queryAll(c.broadcasts, { orderBy: { createdAt: "desc" } });
	const views: BroadcastView[] = [];
	for (const { id, data } of broadcasts) {
		const rows = await queryAll(c.broadcastRecipients, { where: { broadcastId: id }, orderBy: { order: "asc" } });
		const recipients = rows.map((r) => r.data);
		const counts: Record<RecipientStatus, number> = { pending: 0, sent: 0, failed: 0 };
		for (const r of recipients) counts[r.status]++;
		views.push({ ...data, id, counts, recipients });
	}
	return views;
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
 */
export async function runBroadcast<R>(
	worklist: R[],
	send: (row: R) => Promise<SendResult>,
	mark: (row: R, result: SendResult) => Promise<void>,
): Promise<BroadcastRunResult> {
	let sent = 0;
	let failed = 0;
	for (const row of worklist) {
		const result = await send(row);
		await mark(row, result);
		if (result.ok) sent++;
		else if (result.retryable) return { sent, failed, stopped: result.code };
		else failed++;
	}
	return { sent, failed, stopped: null };
}
