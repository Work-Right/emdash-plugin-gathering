import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";
import * as v from "valibot";

import { didsForHandles, type HttpLike } from "../../src/appview.js";
import { buildPeople, type Person, type Recipient } from "../../src/broadcasts/audiences.js";
import { claimRun, createBroadcast, giveUpAfterAttempts, type LedgerCollections, releaseRun, rowId, settled } from "../../src/broadcasts/ledger.js";
import { GatheringError } from "../../src/errors.js";
import { getActiveForm } from "../../src/forms/store.js";
import { createDmSession, type DmConfig, type DmSession, resolveHandle, sendDm } from "../../src/messaging/bsky-dm.js";
import { broadcastHtml } from "../../src/messaging/email-html.js";
import { sendEmail } from "../../src/messaging/email.js";
import type { SendResult } from "../../src/messaging/result.js";
import { DEFAULT_DM_PDS, readDmConfig } from "../../src/settings.js";
import type { Broadcast, BroadcastRecipient, Invite, Registration, StoredForm, WaitlistEntry } from "../../src/storage.js";
import { integer, object } from "../../src/validation.js";
import { forgetSession, savedSession, saveSession } from "./dm-session.js";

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
/** Nobody is claimed later than this, so a send has time to be answered. */
const CLAIM_MS = 20_000;
/** Every request is given up by now, so what happened can still be saved. */
const WRAP_UP_MS = 26_000;
export const HOOK_TIMEOUT_MS = 30_000;
const REQUEST_MS = 10_000;
/** No request starts with less time than this left: its answer would come too late to be heard. */
const ANSWER_MS = 5000;
const APPVIEW_MS = 3000;
/** How often EmDash retries a task that failed: after 1, 2, 4, 8 and 16 minutes. */
const TASK_RETRIES = 5;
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
	/** The run its tasks belong to. */
	chain?: string;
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
	/** The run this belongs to. Retrying a stalled broadcast starts another, and the first one's task may still turn up. */
	chain: v.string(),
	/** Rows up to this `order` are done with. */
	after: integer,
	/** Last row to send to; all of them otherwise. */
	until: v.optional(integer),
	/** Include rows that failed before this time, when Retry was pressed. Later ones were tried by this very run. */
	retry: v.optional(v.string()),
	/** Include the unconfirmed row last changed at exactly this time: the one an organizer said to send again. */
	again: v.optional(v.string()),
	/** Added by EmDash when it runs a failed task again. */
	__emdash: v.optional(object({ retryCount: v.optional(v.number()) })),
});
type Task = v.InferOutput<typeof task>;

export type Progress = "sending" | "stalled" | "idle";
export function progressOf(b: BatchedBroadcast, now: Date): Progress {
	if (b.phase !== "sending") return "idle";
	const last = Math.max(Date.parse(b.batchAt ?? b.createdAt), b.runHeartbeatAt ? Date.parse(b.runHeartbeatAt) : 0);
	return now.getTime() - last > STALLED_MS ? "stalled" : "sending";
}

// ── Requests ──

/** Give up on `work` after `ms`. */
function within<T>(ms: number, work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error("No answer in time")), Math.max(ms, 1));
	});
	return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** EmDash's sandbox drops a request's `signal`, so without this a hung one lasts until the whole request is killed. */
export const limited = (http: HttpLike, left: () => number = () => REQUEST_MS, onRefused?: () => void): HttpLike => ({
	fetch: async (url, init) => {
		if (left() < ANSWER_MS) {
			onRefused?.();
			throw new Error("No time left for this request");
		}
		return within(Math.min(REQUEST_MS, left()), http.fetch(url, init));
	},
});

/** Read once per request: a page shown again after a refusal has no calls to spare for reading it all twice. */
function oncePerRequest<T>(read: (ctx: BroadcastContext) => Promise<T>) {
	const known = new WeakMap<BroadcastContext, Promise<T>>();
	return (ctx: BroadcastContext): Promise<T> => {
		const value = known.get(ctx) ?? read(ctx);
		known.set(ctx, value);
		return value;
	};
}

// ── Who ──

const TOO_MANY = `This version of the plugin can message a gathering of up to ${MAX_PEOPLE} invites, registrations and waitlist entries together. This site has more.`;

/** Everyone known, within a fixed number of storage calls. */
export const loadPeople = oncePerRequest(async (ctx): Promise<Person[]> => {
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
});

// ── Start ──

const later = (now: Date) => new Date(now.getTime() + 1000).toISOString();

/** A new name each time: EmDash deletes a finished task by name, even one that was just rescheduled. */
async function schedule(ctx: BroadcastContext, next: Task, now: Date) {
	if (!ctx.cron) throw new Error("no scheduler");
	await ctx.cron.schedule(`broadcast-${crypto.randomUUID()}`, { schedule: later(now), data: { ...next } });
}

/** Schedule the first batch. If that fails the broadcast is left stopped, ready to try again. */
async function start(ctx: BroadcastContext, first: Task, now: Date) {
	try {
		await schedule(ctx, first, now);
	} catch (error) {
		// One person sent to again says nothing about how the broadcast itself went.
		const one = first.until !== undefined;
		await ctx.storage.broadcasts.updateIf(first.id, { where: { chain: first.chain }, set: { phase: null, ...(one ? {} : { stopped: "NOT_SCHEDULED" }) } });
		ctx.log.error("broadcast not scheduled", { error: String(error) });
		const message = one
			? "The site couldn't schedule that. Press Send again once more."
			: "The broadcast is saved, but the site couldn't schedule it. Open it from the list and press Retry.";
		throw new GatheringError("NOT_SCHEDULED", message, 503);
	}
}

export const dmConfig = oncePerRequest((ctx): Promise<DmConfig | null> => readDmConfig(ctx.settings, DEFAULT_DM_PDS));

/** Check the DM account works, so a wrong password is caught before anything is saved. The first batch uses this session. */
export async function requireDm(ctx: BroadcastContext, now: Date) {
	const config = await dmConfig(ctx);
	if (!config || !ctx.http) throw new GatheringError("NOT_CONFIGURED", "Add the Bluesky DM sender and its app password in this plugin's settings first.", 503);
	const res = await createDmSession(limited(ctx.http), config);
	if (!res.ok) throw new GatheringError("UPSTREAM_FAILED", `Couldn't sign in to the DM account (${res.code}).`, 502);
	await saveSession(ctx.kv, config, res.session, now);
}

/** A batch ran out of time. */
const TOO_SLOW = "TOO_SLOW";
/** Sign-in failures that waiting won't fix. */
const REFUSED_SIGN_INS = new Set(["AuthenticationRequired", "AuthFactorTokenRequired", "AccountTakedown", "InvalidRequest"]);
/** Our session is no good, whoever the message was for. */
export const BAD_SESSION = /^(ExpiredToken|InvalidToken|AuthRequired|AuthenticationRequired|HTTP_401)$/;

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
	const chain = crypto.randomUUID();
	const fresh: Pick<BatchedBroadcast, "phase" | "batchAt" | "chain"> = { phase: "sending", batchAt: now.toISOString(), chain };
	const created = await createBroadcast({ broadcasts, broadcastRecipients: chunked } as unknown as LedgerCollections, { ...input, ...fresh }, now);
	if (!created) return false;
	await broadcasts.updateIf(input.id, { where: { runId: created.run }, set: { runId: null, runHeartbeatAt: null } });
	await start(ctx, { id: input.id, chain, after: -1 }, now);
	return true;
}

/** Start another run, unless one is going. */
async function restart(ctx: BroadcastContext, first: Omit<Task, "chain">, now: Date) {
	const chain = crypto.randomUUID();
	const current = await ctx.storage.broadcasts.getVersioned(first.id);
	if (!current) throw GatheringError.notFound("Broadcast not found.");
	const busy = GatheringError.conflict("This broadcast is already sending.");
	const progress = progressOf(current.value, now);
	if (progress === "sending") throw busy;
	const res = await ctx.storage.broadcasts.compareAndSet(first.id, current.revision, {
		...current.value,
		phase: "sending",
		chain,
		batchAt: now.toISOString(),
		runId: null,
		runHeartbeatAt: null,
		// Sending to one person doesn't finish a run that broke off.
		...(progress === "stalled" ? { stopped: "STALLED" } : {}),
	});
	if (!res.applied) throw busy;
	await start(ctx, { ...first, chain }, now);
}

/** Try everyone not reached yet, once each, except the unconfirmed. */
export const retryBroadcast = (ctx: BroadcastContext, id: string, now: Date) => restart(ctx, { id, after: -1, retry: now.toISOString() }, now);

/** Send again to one unconfirmed person, on an organizer's word that it's all right if it arrives twice. */
export async function resendTo(ctx: BroadcastContext, id: string, key: string, now: Date) {
	const row = await ctx.storage.broadcastRecipients.get(rowId(id, key));
	if (row?.errorCode !== UNCONFIRMED) throw GatheringError.conflict("That person's status has changed. Check it before sending again.");
	await restart(ctx, { id, after: row.order - 1, until: row.order, again: row.updatedAt }, now);
}

// ── Batches ──

/** One scheduled batch. A throw makes EmDash run the same task again later. */
export async function runBatch(ctx: BroadcastContext, data: unknown, clock: () => Date = () => new Date()): Promise<void> {
	const parsed = v.safeParse(task, data);
	if (!parsed.success) return;
	const { __emdash, ...current } = parsed.output;
	const { id, until } = current;
	const { broadcasts } = ctx.storage;
	const started = clock();
	const claim = await claimRun(broadcasts as StorageCollection<Broadcast>, id, started);
	if (!claim.ok) {
		if (claim.reason === "missing") return;
		// The last run died holding it. EmDash waits longer before each retry, past the end of the lease.
		throw new Error("broadcast is held by another run");
	}
	const { run } = claim;
	let result: Batch | null = null;
	try {
		const batch = await sendRows(ctx, parsed.output, () => clock().getTime() - started.getTime(), clock);
		if (batch.putOff && (__emdash?.retryCount ?? 0) < TASK_RETRIES) throw new Error(`put off: ${batch.stopped}`);
		result = batch;
	} finally {
		if (result?.superseded) return releaseRun(broadcasts as StorageCollection<Broadcast>, id, run);
		const more = result === null || result.more;
		// One person sent to again says nothing about the rest of the run.
		const settledFor = result !== null && (until === undefined || result.stopped !== null);
		const held = await broadcasts.updateIf(id, {
			where: { runId: run },
			set: { runId: null, runHeartbeatAt: null, batchAt: clock().toISOString(), phase: more ? "sending" : null, ...(settledFor ? { stopped: result!.stopped } : {}) },
		});
		if (result?.more && held.applied) {
			await schedule(ctx, { ...current, after: result.cursor }, clock());
		}
		if (result && !result.more && result.dm) await forgetSession(ctx.kv);
	}
}

interface Batch {
	/** Rows up to this `order` are done with. */
	cursor: number;
	more: boolean;
	stopped: string | null;
	dm: boolean;
	/** Another run has replaced this one, so nothing was sent. */
	superseded?: boolean;
	/** Nobody was tried, for a reason that may pass: worth EmDash running this task again. */
	putOff?: boolean;
}

async function sendRows(ctx: BroadcastContext, { id, chain, after, until, retry, again }: Task, elapsed: () => number, clock: () => Date): Promise<Batch> {
	const rows = ctx.storage.broadcastRecipients;
	const broadcast = await ctx.storage.broadcasts.get(id);
	if (broadcast?.chain !== chain) return { cursor: after, more: false, stopped: null, dm: false, superseded: true };
	const page = await rows.query({
		where: {
			broadcastId: id,
			status: retry || again ? { in: ["pending", "failed"] } : "pending",
			order: { gt: after, ...(until === undefined ? {} : { lte: until }) },
		},
		orderBy: { order: "asc" },
		limit: 50,
	});
	const todo = page.items.map((i) => i.data).filter((r) => {
		if (r.errorCode === UNCONFIRMED) return r.updatedAt === again;
		return r.status === "pending" || (retry !== undefined && r.updatedAt < retry);
	});
	const dm = broadcast.channel === "dm";
	const end = (stopped: string | null) => ({ cursor: after, more: false, stopped, dm });
	if (!page.items.length) return end(null);
	if (!todo.length) return { cursor: page.items.at(-1)!.data.order, more: page.hasMore, stopped: null, dm };

	// Claiming, reading, the last save, releasing, scheduling the next task, and one log line.
	let left = CALLS - 8;
	const sender = broadcast.channel === "email" ? emailSender(ctx, broadcast, () => WRAP_UP_MS - elapsed()) : await dmSender(ctx, broadcast, todo, () => WRAP_UP_MS - elapsed(), clock);
	if ("stopped" in sender) return { ...end(sender.stopped), putOff: sender.putOff };
	left -= sender.setup;

	let cursor = after;
	/** Outcomes not saved yet: they go in the same call as the next person's claim. */
	let outcome: BroadcastRecipient[] = [];
	const save = (next: BroadcastRecipient[]) => rows.putMany(next.map((data) => ({ id: rowId(id, data.broadcastId === id ? data.key : data.did!), data })));
	let stopped: string | null = null;
	/** Why this batch broke off before the next person, through no fault of theirs. */
	let trouble: string | null = null;
	let sentAll = true;
	for (const row of todo) {
		if (sender.cost(row) > left || elapsed() > SEND_MS) {
			sentAll = false;
			break;
		}
		left -= sender.cost(row);
		const before = { ...row };
		const ready = await sender.prepare(row);
		// Too late to hear back from a send, or even past this run's lease, with another run on this row.
		if (elapsed() > CLAIM_MS) {
			trouble = TOO_SLOW;
			break;
		}
		let result: SendResult;
		if ("ok" in ready) result = ready;
		else {
			Object.assign(row, ready.found);
			const unconfirmed: BroadcastRecipient = { ...row, status: "failed", errorCode: UNCONFIRMED, detail: UNCONFIRMED_DETAIL, updatedAt: clock().toISOString() };
			await save([...outcome, ...ready.save, unconfirmed]);
			outcome = [];
			result = await sender.send(row);
			if (!result.ok && result.maybeSent) {
				cursor = row.order;
				outcome = [{ ...unconfirmed, attempts: row.attempts + 1, detail: `${UNCONFIRMED_DETAIL} (${result.code})` }];
				stopped = result.code;
				break;
			}
		}
		if (!result.ok && (result.code === TOO_SLOW || result.code === "NOT_CONFIGURED" || BAD_SESSION.test(result.code))) {
			// Back as they were, with no attempt used up.
			if (!("ok" in ready)) outcome.push(before);
			trouble = result.code;
			break;
		}
		cursor = row.order;
		const final = giveUpAfterAttempts(row, result);
		outcome.push(settled(row, final, clock().toISOString()));
		if (!final.ok && final.retryable) {
			stopped = final.code;
			break;
		}
	}
	if (outcome.length) await save(outcome);
	// A session refused as soon as it was made won't be any better next time.
	const refused = trouble !== null && BAD_SESSION.test(trouble);
	if (trouble === "NOT_CONFIGURED" || (refused && sender.fresh)) stopped = trouble;
	const nobody = stopped === null && cursor === after && (trouble !== null || !sentAll);
	const more = stopped === null && !nobody && (trouble !== null || !sentAll || page.hasMore);
	if (refused) await forgetSession(ctx.kv);
	if (nobody) return { ...end(trouble ?? TOO_SLOW), putOff: true };
	return { cursor, more, stopped, dm };
}

type Failure = Extract<SendResult, { ok: false }>;

interface Sender {
	/** Calls made to get ready. */
	setup: number;
	/** Whether it signed in for this batch. */
	fresh?: boolean;
	/** The most calls this row takes: preparing, claiming and sending. */
	cost(row: BroadcastRecipient): number;
	/** Whatever can fail before a send. Otherwise what was found out, and rows to save with the claim. */
	prepare(row: BroadcastRecipient): Promise<Failure | { found: Partial<BroadcastRecipient>; save: BroadcastRecipient[] }>;
	send(row: BroadcastRecipient): Promise<SendResult>;
}

function emailSender(ctx: BroadcastContext, { subject, body }: Broadcast, left: () => number): Sender {
	const html = broadcastHtml(subject, body);
	return {
		setup: 0,
		cost: () => 2,
		prepare: async ({ email }) => (email ? { found: {}, save: [] } : { ok: false, code: "NO_EMAIL", retryable: false }),
		// sendEmail never throws, so a failure here is the time running out.
		send: ({ email }) =>
			within(left(), sendEmail(ctx.email, { to: email!, subject, text: body, html })).catch(() => ({ ok: false, code: "TIMEOUT", retryable: true, maybeSent: true })),
	};
}

/**
 * DMs go to an account, and most invites are only a handle. Two handles, or a
 * handle and a DID, can be the same account, so an account reached by handle
 * gets a marker under the id its DID row would have. Markers belong to no
 * broadcast, so they're never counted or sent to.
 */
async function dmSender(
	ctx: BroadcastContext,
	{ body }: Broadcast,
	todo: BroadcastRecipient[],
	left: () => number,
	clock: () => Date,
): Promise<Sender | { stopped: string; putOff: boolean }> {
	const config = await dmConfig(ctx);
	if (!config || !ctx.http) return { stopped: "NOT_CONFIGURED", putOff: false };
	let refused = false;
	const http = limited(ctx.http, left, () => (refused = true));
	/** A request that never went out says nothing about the person. */
	const slow = (): Failure => ({ ok: false, code: TOO_SLOW, retryable: true });
	// Two settings, the saved session, the appview, and the rows it leads to.
	let setup = 5;
	let session = await savedSession(ctx.kv, config, clock());
	if (!session) {
		const signedIn = await createDmSession(http, config);
		if (!signedIn.ok) return { stopped: signedIn.code, putOff: !REFUSED_SIGN_INS.has(signedIn.code) };
		session = signedIn.session;
		await saveSession(ctx.kv, config, session, clock());
		setup += 2;
	}
	const signedInAs = session;
	const rows = ctx.storage.broadcastRecipients;
	const accountId = (did: string) => rowId(todo[0]!.broadcastId, did);
	// More than fit in a batch, and few enough for one appview call.
	const handles = todo.slice(0, 10).flatMap((r) => (!r.did && r.handle ? [r.handle] : []));
	// Only a shortcut, so not worth waiting long for.
	const dids = await within(APPVIEW_MS, didsForHandles(http, handles)).catch(() => new Map<string, string>());
	/** Account → the key of the row that reaches it. */
	const reachedBy = new Map<string, string>();
	if (dids.size) {
		const found = await rows.getMany([...dids.values()].map(accountId));
		for (const did of dids.values()) if (found.has(accountId(did))) reachedBy.set(did, found.get(accountId(did))!.key);
	}
	return {
		setup,
		fresh: setup > 5,
		cost: (row) => (row.did || dids.has(row.handle ?? "") ? 3 : 5),
		async prepare(row) {
			if (row.did) return { found: {}, save: [] };
			if (!row.handle) return { ok: false, code: "UNRESOLVED_HANDLE", retryable: false };
			let did = dids.get(row.handle);
			if (!did) {
				const resolved = await resolveHandle(http, signedInAs, row.handle);
				if (!resolved.ok) return refused ? slow() : resolved;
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
		async send(row) {
			const result = await sendDm(http, signedInAs, row.did!, body);
			return refused && !result.ok ? slow() : result;
		},
	};
}
