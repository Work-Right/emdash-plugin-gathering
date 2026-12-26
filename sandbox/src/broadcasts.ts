import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";
import * as v from "valibot";

import { didsForHandles } from "../../src/appview.js";
import { buildPeople, type Person, type Recipient } from "../../src/broadcasts/audiences.js";
import { claimRun, createBroadcast, giveUpAfterAttempts, type LedgerCollections, rowId, settled } from "../../src/broadcasts/ledger.js";
import { GatheringError } from "../../src/errors.js";
import { getActiveForm } from "../../src/forms/store.js";
import { createDmSession, type DmConfig, type DmSession, resolveHandle, sendDm } from "../../src/messaging/bsky-dm.js";
import { broadcastHtml } from "../../src/messaging/email-html.js";
import { sendEmail } from "../../src/messaging/email.js";
import type { SendResult } from "../../src/messaging/result.js";
import { DEFAULT_DM_PDS, readDmConfig } from "../../src/settings.js";
import type { Broadcast, BroadcastRecipient, Invite, Registration, StoredForm, WaitlistEntry } from "../../src/storage.js";
import { integer, object } from "../../src/validation.js";

/**
 * Broadcasts in batches. Cloudflare stops a sandboxed plugin after 30 calls, so
 * sending only saves the recipient list and schedules a task; each task sends
 * to a few people and schedules the next.
 *
 * Nobody is sent the same message twice by a run that dies and resumes. Before
 * a send, that person's row is saved as UNCONFIRMED; the outcome replaces it
 * afterwards. A row left that way was in flight when its run died, so no run
 * picks it up again: only an organizer can, one person at a time.
 */

/** The message may or may not have arrived. */
export const UNCONFIRMED = "UNCONFIRMED";
const UNCONFIRMED_DETAIL = "The send was interrupted, so this may have arrived.";

/** Calls out of the sandbox in one batch; Cloudflare stops it at 30. */
const CALLS = 25;
/** No new send starts this long into a batch: EmDash gives the hook 30 seconds. */
const SEND_MS = 15_000;
export const HOOK_TIMEOUT_MS = 30_000;
/** EmDash retries a task that died for up to 31 minutes, but the lease lets one in after 10. Past this, nothing is coming. */
const STALLED_MS = 20 * 60 * 1000;

/** The most people one broadcast reaches, and the most rows read to work out who they are. */
export const MAX_PEOPLE = 800;
const PUT_ROWS = 400;

/** What the sandboxed build adds to a stored broadcast. */
export interface BatchedBroadcast extends Broadcast {
	/** Set from Send or Retry until the last batch. */
	phase?: "sending" | null;
	/** Code of the failure that stopped the last run. */
	stopped?: string | null;
	/** When a run was last started or a batch last finished. */
	batchAt?: string;
}

export interface BroadcastContext extends Omit<PluginContext, "storage"> {
	storage: {
		invites: StorageCollection<Invite>;
		waitlist: StorageCollection<WaitlistEntry>;
		forms: StorageCollection<StoredForm>;
		registrations: StorageCollection<Registration>;
		broadcasts: StorageCollection<BatchedBroadcast>;
		broadcastRecipients: StorageCollection<BroadcastRecipient>;
	};
}

const task = object({
	id: v.string(),
	/** Rows up to this `order` are done with. */
	after: integer,
	/** Last row to send to; all of them otherwise. */
	until: v.optional(integer),
	/** Include rows that failed before. */
	retry: v.optional(v.boolean()),
});
type Task = v.InferOutput<typeof task>;

export type Progress = "sending" | "stalled" | "idle";
export function progressOf(b: BatchedBroadcast, now: Date): Progress {
	if (b.phase !== "sending") return "idle";
	const last = Math.max(Date.parse(b.batchAt ?? b.createdAt), b.runHeartbeatAt ? Date.parse(b.runHeartbeatAt) : 0);
	return now.getTime() - last > STALLED_MS ? "stalled" : "sending";
}

// ── Who ──

const TOO_MANY = `This version of the plugin can message a gathering of up to ${MAX_PEOPLE} invites, registrations and waitlist entries together. This site has more.`;

/** Everyone known, within a fixed number of storage calls. */
export async function loadPeople(ctx: BroadcastContext): Promise<Person[]> {
	let rows = 0;
	const all = async <T>(coll: StorageCollection<T>, where?: { formId: string }): Promise<T[]> => {
		const out: T[] = [];
		let cursor: string | undefined;
		do {
			const page = await coll.query({ ...(where ? { where } : {}), limit: 100, ...(cursor ? { cursor } : {}) });
			out.push(...page.items.map((i) => i.data));
			rows += page.items.length;
			if (rows > MAX_PEOPLE || (page.hasMore && rows === MAX_PEOPLE)) throw GatheringError.badRequest(TOO_MANY);
			cursor = page.hasMore ? page.cursor : undefined;
		} while (cursor);
		return out;
	};
	const active = await getActiveForm(ctx.storage.forms, ctx.kv);
	const invites = await all(ctx.storage.invites);
	const registrations = active ? await all(ctx.storage.registrations, { formId: active.id }) : [];
	const waitlist = await all(ctx.storage.waitlist);
	return buildPeople(invites, registrations, active?.form ?? null, waitlist);
}

// ── Start ──

const later = (now: Date) => new Date(now.getTime() + 1000).toISOString();

/** A new name each time: EmDash deletes a finished task by name, even one that was just rescheduled. */
async function schedule(ctx: BroadcastContext, next: Task, now: Date) {
	if (!ctx.cron) throw new Error("no scheduler");
	await ctx.cron.schedule(`broadcast-${crypto.randomUUID()}`, { schedule: later(now), data: { ...next } });
}

/** Schedule the first batch. If that fails the broadcast is left stopped, ready for Retry. */
async function start(ctx: BroadcastContext, first: Task, now: Date) {
	try {
		await schedule(ctx, first, now);
	} catch (error) {
		await ctx.storage.broadcasts.updateIf(first.id, { where: { phase: "sending" }, set: { phase: null, stopped: "NOT_SCHEDULED" } });
		ctx.log.error("broadcast not scheduled", { error: String(error) });
		throw new GatheringError("NOT_SCHEDULED", "The broadcast is saved, but the site couldn't schedule it. Open it from the list and press Retry.", 503);
	}
}

export const dmConfig = (ctx: BroadcastContext): Promise<DmConfig | null> => readDmConfig(ctx.settings, DEFAULT_DM_PDS);

async function signIn(ctx: BroadcastContext): Promise<{ ok: true; session: DmSession } | { ok: false; code: string }> {
	const config = await dmConfig(ctx);
	const res = config && ctx.http ? await createDmSession(ctx.http, config) : null;
	return res ?? { ok: false, code: "NOT_CONFIGURED" };
}

/** Check the DM account works, so a wrong password is caught before anything is saved. */
export async function requireDm(ctx: BroadcastContext) {
	const res = await signIn(ctx);
	if (res.ok) return;
	if (res.code === "NOT_CONFIGURED") throw new GatheringError("NOT_CONFIGURED", "Add the Bluesky DM sender and its app password in this plugin's settings first.", 503);
	throw new GatheringError("UPSTREAM_FAILED", `Couldn't sign in to the DM account (${res.code}).`, 502);
}

/** Save the message and everyone it goes to, and schedule the first batch. False when `id` was already sent. */
export async function sendBroadcast(
	ctx: BroadcastContext,
	input: Pick<Broadcast, "channel" | "subject" | "body" | "audience" | "extras" | "sentBy"> & { id: string; recipients: Recipient[] },
	now: Date,
): Promise<boolean> {
	const { broadcasts, broadcastRecipients: rows } = ctx.storage;
	const chunked = {
		putMany: async (items: Array<{ id: string; data: BroadcastRecipient }>) => {
			for (let i = 0; i < items.length; i += PUT_ROWS) await rows.putMany(items.slice(i, i + PUT_ROWS));
		},
		deleteMany: (ids: string[]) => rows.deleteMany(ids),
	};
	const fresh: Pick<BatchedBroadcast, "phase" | "batchAt"> = { phase: "sending", batchAt: now.toISOString() };
	const created = await createBroadcast({ broadcasts, broadcastRecipients: chunked } as unknown as LedgerCollections, { ...input, ...fresh }, now);
	if (!created) return false;
	await broadcasts.updateIf(input.id, { where: { runId: created.run }, set: { runId: null, runHeartbeatAt: null } });
	await start(ctx, { id: input.id, after: -1 }, now);
	return true;
}

/** Start another run, unless one is going. */
async function restart(ctx: BroadcastContext, first: Task, now: Date) {
	const current = await ctx.storage.broadcasts.getVersioned(first.id);
	if (!current) throw GatheringError.notFound("Broadcast not found.");
	const busy = GatheringError.conflict("This broadcast is already sending.");
	if (progressOf(current.value, now) === "sending") throw busy;
	const res = await ctx.storage.broadcasts.compareAndSet(first.id, current.revision, {
		...current.value,
		phase: "sending",
		batchAt: now.toISOString(),
		runId: null,
		runHeartbeatAt: null,
	});
	if (!res.applied) throw busy;
	await start(ctx, first, now);
}

/** Try everyone not reached yet, once each, except the unconfirmed. */
export const retryBroadcast = (ctx: BroadcastContext, id: string, now: Date) => restart(ctx, { id, after: -1, retry: true }, now);

/** Send again to one unconfirmed person, on an organizer's word that it's all right if it arrives twice. */
export async function resendTo(ctx: BroadcastContext, id: string, key: string, now: Date) {
	const row = await ctx.storage.broadcastRecipients.get(rowId(id, key));
	if (row?.errorCode !== UNCONFIRMED) throw GatheringError.conflict("That person's status has changed. Check it before sending again.");
	await restart(ctx, { id, after: row.order - 1, until: row.order }, now);
	// Only now, so a run already under way can't pick it up as well.
	await ctx.storage.broadcastRecipients.updateIf(rowId(id, key), {
		where: { errorCode: UNCONFIRMED },
		set: { status: "pending", errorCode: null, detail: null, attempts: 0 },
	});
}

// ── Batches ──

/** One scheduled batch. A throw makes EmDash run the same task again later. */
export async function runBatch(ctx: BroadcastContext, data: unknown, clock: () => Date = () => new Date()): Promise<void> {
	const parsed = v.safeParse(task, data);
	if (!parsed.success) return;
	const { id, until, retry } = parsed.output;
	const { broadcasts } = ctx.storage;
	const started = clock();
	const claim = await claimRun(broadcasts as StorageCollection<Broadcast>, id, started);
	if (!claim.ok) {
		if (claim.reason === "missing") return;
		// The last run died holding it. EmDash waits longer before each retry, past the end of the lease.
		throw new Error("broadcast is held by another run");
	}
	const { run } = claim;
	let result: { cursor: number; more: boolean; stopped: string | null } | null = null;
	try {
		result = await sendRows(ctx, parsed.output, started, clock);
	} finally {
		const more = result === null || result.more;
		// One person sent to again says nothing about the rest of the run.
		const settledFor = result !== null && (until === undefined || result.stopped !== null);
		const held = await broadcasts.updateIf(id, {
			where: { runId: run },
			set: { runId: null, runHeartbeatAt: null, batchAt: clock().toISOString(), phase: more ? "sending" : null, ...(settledFor ? { stopped: result!.stopped } : {}) },
		});
		if (result?.more && held.applied) {
			await schedule(ctx, { id, after: result.cursor, ...(until === undefined ? {} : { until }), ...(retry ? { retry } : {}) }, clock());
		}
	}
}

async function sendRows(ctx: BroadcastContext, { id, after, until, retry }: Task, started: Date, clock: () => Date) {
	const rows = ctx.storage.broadcastRecipients;
	const broadcast = await ctx.storage.broadcasts.get(id);
	const page = await rows.query({
		where: {
			broadcastId: id,
			status: retry ? { in: ["pending", "failed"] } : "pending",
			order: { gt: after, ...(until === undefined ? {} : { lte: until }) },
		},
		orderBy: { order: "asc" },
		limit: 50,
	});
	const todo = page.items.map((i) => i.data).filter((r) => r.errorCode !== UNCONFIRMED);
	const end = (stopped: string | null) => ({ cursor: after, more: false, stopped });
	if (!broadcast || !page.items.length) return end(null);
	if (!todo.length) return { cursor: page.items.at(-1)!.data.order, more: page.hasMore, stopped: null };

	// Claiming, reading, the last save, releasing, scheduling the next task, and one log line.
	let left = CALLS - 8;
	const sender = broadcast.channel === "email" ? emailSender(ctx, broadcast) : await dmSender(ctx, broadcast, todo);
	if ("stopped" in sender) return end(sender.stopped);
	left -= sender.setup;

	let cursor = after;
	/** Outcomes not saved yet: they go in the same call as the next person's claim. */
	let outcome: BroadcastRecipient[] = [];
	const save = (next: BroadcastRecipient[]) => rows.putMany(next.map((data) => ({ id: rowId(id, data.broadcastId === id ? data.key : data.did!), data })));
	let stopped: string | null = null;
	let sentAll = true;
	for (const row of todo) {
		if (sender.cost(row) > left || clock().getTime() - started.getTime() > SEND_MS) {
			sentAll = false;
			break;
		}
		left -= sender.cost(row);
		const ready = await sender.prepare(row);
		// A lookup that hung this long may have outlived this run's lease, so another run may be on this row.
		if (clock().getTime() - started.getTime() > HOOK_TIMEOUT_MS) {
			sentAll = false;
			break;
		}
		cursor = row.order;
		let result: SendResult;
		if ("ok" in ready) result = ready;
		else {
			Object.assign(row, ready.found);
			const unconfirmed: BroadcastRecipient = { ...row, status: "failed", errorCode: UNCONFIRMED, detail: UNCONFIRMED_DETAIL, updatedAt: clock().toISOString() };
			await save([...outcome, ...ready.save, unconfirmed]);
			outcome = [];
			result = await sender.send(row);
			if (!result.ok && result.maybeSent) {
				outcome = [{ ...unconfirmed, attempts: row.attempts + 1, detail: `${UNCONFIRMED_DETAIL} (${result.code})` }];
				stopped = result.code;
				break;
			}
		}
		const final = giveUpAfterAttempts(row, result);
		outcome.push(settled(row, final, clock().toISOString()));
		if (!final.ok && final.retryable) {
			stopped = final.code;
			break;
		}
	}
	if (outcome.length) await save(outcome);
	return { cursor, more: stopped === null && (!sentAll || page.hasMore), stopped };
}

type Failure = Extract<SendResult, { ok: false }>;

interface Sender {
	/** Calls made to get ready. */
	setup: number;
	/** The most calls this row takes: preparing, claiming and sending. */
	cost(row: BroadcastRecipient): number;
	/** Whatever can fail before a send. Otherwise what was found out, and rows to save with the claim. */
	prepare(row: BroadcastRecipient): Promise<Failure | { found: Partial<BroadcastRecipient>; save: BroadcastRecipient[] }>;
	send(row: BroadcastRecipient): Promise<SendResult>;
}

function emailSender(ctx: BroadcastContext, { subject, body }: Broadcast): Sender {
	const html = broadcastHtml(subject, body);
	return {
		setup: 0,
		cost: () => 2,
		prepare: async ({ email }) => (email ? { found: {}, save: [] } : { ok: false, code: "NO_EMAIL", retryable: false }),
		send: ({ email }) => sendEmail(ctx.email, { to: email!, subject, text: body, html }),
	};
}

/**
 * DMs go to an account, and most invites are only a handle. Two handles, or a
 * handle and a DID, can be the same account, so an account reached by handle
 * gets a marker under the id its DID row would have. Markers belong to no
 * broadcast, so they're never counted or sent to.
 */
async function dmSender(ctx: BroadcastContext, { body }: Broadcast, todo: BroadcastRecipient[]): Promise<Sender | { stopped: string }> {
	const signedIn = await signIn(ctx);
	if (!signedIn.ok) return { stopped: signedIn.code };
	const { session } = signedIn;
	const http = ctx.http!;
	const rows = ctx.storage.broadcastRecipients;
	const accountId = (did: string) => rowId(todo[0]!.broadcastId, did);
	// More than fit in a batch, and few enough for one appview call.
	const handles = todo.slice(0, 10).flatMap((r) => (!r.did && r.handle ? [r.handle] : []));
	const dids = await didsForHandles(http, handles);
	/** Account → the key of the row that reaches it. */
	const reachedBy = new Map<string, string>();
	if (dids.size) {
		const found = await rows.getMany([...dids.values()].map(accountId));
		for (const did of dids.values()) if (found.has(accountId(did))) reachedBy.set(did, found.get(accountId(did))!.key);
	}
	return {
		// Two settings, signing in, the appview, and the rows above.
		setup: 5,
		cost: (row) => (row.did || dids.has(row.handle ?? "") ? 3 : 5),
		async prepare(row) {
			if (row.did) return { found: {}, save: [] };
			if (!row.handle) return { ok: false, code: "UNRESOLVED_HANDLE", retryable: false };
			let did = dids.get(row.handle);
			if (!did) {
				const resolved = await resolveHandle(http, session, row.handle);
				if (!resolved.ok) return resolved;
				did = resolved.did;
				const taken = reachedBy.has(did) ? null : await rows.get(accountId(did));
				if (taken) reachedBy.set(did, taken.key);
			}
			if ((reachedBy.get(did) ?? row.key) !== row.key) {
				return { ok: false, code: "DUPLICATE", retryable: false, detail: "Another row already reaches this account." };
			}
			reachedBy.set(did, row.key);
			return { found: { did }, save: [{ ...row, did, broadcastId: `reached:${row.broadcastId}` }] };
		},
		send: (row) => sendDm(http, session, row.did!, body),
	};
}
