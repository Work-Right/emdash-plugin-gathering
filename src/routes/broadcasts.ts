import type { RouteContext, StorageCollection } from "emdash";
import * as v from "valibot";

import { AUDIENCES, audienceCounts, buildPeople, type Person, recipientsFor, resolveExtras } from "../broadcasts/audiences.js";
import {
	type BroadcastRunResult,
	claimRun,
	createBroadcast,
	getBroadcast,
	getBroadcastView,
	giveUpAfterAttempts,
	type LedgerCollections,
	listBroadcasts,
	markRecipient,
	releaseRun,
	renewRun,
	runBroadcast,
	unsentRecipients,
} from "../broadcasts/ledger.js";
import { checkMessage, dmSession, messageFields, requireDmConfig, requireEmail, sendTest, testInput } from "../broadcasts/message.js";
import { GatheringError } from "../errors.js";
import { getActiveForm } from "../forms/store.js";
import { type DmSession, resolveHandle, sendDm } from "../messaging/bsky-dm.js";
import { broadcastHtml } from "../messaging/email-html.js";
import { sendEmail } from "../messaging/email.js";
import type { SendResult } from "../messaging/result.js";
import { DEFAULT_DM_PDS, readDmConfig } from "../settings.js";
import { type Broadcast, type BroadcastRecipient, type Invite, queryAll, type Registration, type StoredForm, type WaitlistEntry } from "../storage.js";
import { listRegistrations } from "../registrations.js";
import { maxText, object, parseInput, text } from "../validation.js";

const { channel, subject, body } = messageFields;
const broadcastId = object({ id: text(1, 100) });

/** Inputs for the broadcast routes, checked before each handler runs. */
export const broadcastInputs = {
	test: testInput,
	send: object({
		channel,
		audience: v.nullable(v.picklist(AUDIENCES)),
		extras: v.pipe(v.array(maxText(320)), v.maxLength(500)),
		subject,
		body,
		/**
		 * Idempotency key, one per compose: becomes the broadcast id, so a
		 * double click or a resubmit is a 409 instead of a second delivery.
		 */
		requestId: v.optional(
			v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,100}$/, "requestId must be 8-100 letters, digits, _ or -.")),
		),
	}),
	retry: broadcastId,
	get: broadcastId,
};

function collections(ctx: RouteContext) {
	return {
		invites: ctx.storage.invites as StorageCollection<Invite>,
		forms: ctx.storage.forms as StorageCollection<StoredForm>,
		registrations: ctx.storage.registrations as StorageCollection<Registration>,
		broadcasts: ctx.storage.broadcasts as StorageCollection<Broadcast>,
		broadcastRecipients: ctx.storage.broadcastRecipients as StorageCollection<BroadcastRecipient>,
		waitlist: ctx.storage.waitlist as StorageCollection<WaitlistEntry>,
	};
}

export function runMessage(run: BroadcastRunResult): string {
	return [
		`Sent ${run.sent}.`,
		run.failed ? `${run.failed} failed.` : null,
		run.stopped ? `Stopped at ${run.stopped}; retry to resume.` : null,
	]
		.filter(Boolean)
		.join(" ");
}

/**
 * Organizer broadcast routes (Admin only, like every organizer route).
 * `now` is injectable for tests; `dmPds` is the DM sender's PDS origin,
 * which must also be in the plugin's allowedHosts.
 */
export function createBroadcastHandlers(opts: { now?: () => Date; dmPds?: string } = {}) {
	const now = opts.now ?? (() => new Date());
	const dmPds = opts.dmPds ?? DEFAULT_DM_PDS;

	async function loadPeople(ctx: RouteContext): Promise<Person[]> {
		const c = collections(ctx);
		const active = await getActiveForm(c.forms, ctx.kv);
		const registrations = active ? await listRegistrations(c.registrations, active.id) : [];
		const invites = (await queryAll(c.invites, {})).map((r) => r.data);
		const waitlist = (await queryAll(c.waitlist, {})).map((r) => r.data);
		return buildPeople(invites, registrations, active?.form ?? null, waitlist);
	}

	/** Send everything still unsent for `id`, then give the run back. */
	async function execute(
		ctx: RouteContext,
		c: LedgerCollections,
		id: string,
		run: string,
		broadcast: Pick<Broadcast, "channel" | "subject" | "body">,
		session: DmSession | null,
	): Promise<BroadcastRunResult> {
		try {
			const worklist = await unsentRecipients(c.broadcastRecipients, id);
			// One DM per account: a handle row can resolve to a DID that another
			// row (an extra, or an earlier send) already covers.
			const dmed = new Set<string>();
			if (broadcast.channel === "dm") {
				const sentRows = await queryAll(c.broadcastRecipients, { where: { broadcastId: id, status: "sent" } });
				for (const r of sentRows) if (r.data.did) dmed.add(r.data.did);
			}
			const send = async (row: BroadcastRecipient): Promise<SendResult> => {
				if (broadcast.channel === "email") {
					if (!row.email) return { ok: false, code: "NO_EMAIL", retryable: false };
					return sendEmail(ctx.email, {
						to: row.email,
						subject: broadcast.subject,
						text: broadcast.body,
						html: broadcastHtml(broadcast.subject, broadcast.body),
					});
				}
				if (!session || !ctx.http) return { ok: false, code: "NOT_CONFIGURED", retryable: true };
				if (!row.did && row.handle) {
					const resolved = await resolveHandle(ctx.http, session, row.handle);
					if (!resolved.ok) return resolved;
					row.did = resolved.did;
				}
				if (!row.did) return { ok: false, code: "UNRESOLVED_HANDLE", retryable: false };
				if (dmed.has(row.did)) {
					return { ok: false, code: "DUPLICATE", retryable: false, detail: "Another row already reaches this account." };
				}
				const result = await sendDm(ctx.http, session, row.did, broadcast.body);
				if (result.ok) dmed.add(row.did);
				return result;
			};
			return await runBroadcast(
				worklist,
				async (row) => giveUpAfterAttempts(row, await send(row)),
				(row, result) => markRecipient(c.broadcastRecipients, row, result, now().toISOString()),
				() => renewRun(c.broadcasts, id, run, now()),
			);
		} finally {
			await releaseRun(c.broadcasts, id, run);
		}
	}

	return {
		/** Everyone known, per-audience counts, and which channels can send. */
		async audiences(ctx: RouteContext) {
			const people = await loadPeople(ctx);
			return {
				people,
				audiences: audienceCounts(people),
				channels: { email: Boolean(ctx.email), dm: Boolean(ctx.http && (await readDmConfig(ctx.settings, dmPds))) },
			};
		},

		/** History: newest first, with per-status counts. */
		async list(ctx: RouteContext) {
			return { broadcasts: await listBroadcasts(collections(ctx)) };
		},

		/** One broadcast with every recipient row. */
		async get(ctx: RouteContext) {
			const input = parseInput(broadcastInputs.get, ctx.input);
			const broadcast = await getBroadcastView(collections(ctx), input.id);
			if (!broadcast) throw GatheringError.notFound("Broadcast not found.");
			return { broadcast };
		},

		/** One message to the organizer's own address or handle; nothing is recorded. */
		async test(ctx: RouteContext) {
			return sendTest(ctx, parseInput(broadcastInputs.test, ctx.input), dmPds);
		},

		/** Snapshot the recipients, then send in order. */
		async send(ctx: RouteContext) {
			const input = parseInput(broadcastInputs.send, ctx.input);
			const subj = checkMessage(input.channel, input);
			if (input.channel === "email") requireEmail(ctx);
			else await requireDmConfig(ctx, dmPds);

			const people = await loadPeople(ctx);
			const extras = resolveExtras(input.extras, people, input.channel);
			if (!extras.ok) {
				throw GatheringError.badRequest(`Can't send to: ${extras.bad.join(", ")}.`, { bad: extras.bad });
			}
			const recipients = recipientsFor(input.audience, people, extras.recipients, input.channel);
			if (!recipients.length) {
				throw GatheringError.badRequest(
					input.channel === "email" ? "Nobody with an email address to send to." : "Nobody to send to.",
				);
			}
			// Sign in before snapshotting, so a bad app password doesn't leave a
			// broadcast with every row pending.
			const session = input.channel === "dm" ? await dmSession(ctx, dmPds) : null;

			const c = collections(ctx);
			const broadcast = {
				channel: input.channel,
				subject: subj,
				body: input.body,
				audience: input.audience,
				extras: input.extras,
				sentBy: ctx.user?.id ?? "unknown",
			};
			const created = await createBroadcast(
				c,
				{ ...broadcast, recipients, ...(input.requestId ? { id: input.requestId } : {}) },
				now(),
			);
			if (!created) throw GatheringError.conflict("This broadcast was already sent.");
			const { id, run } = created;
			const result = await execute(ctx, c, id, run, broadcast, session);
			return { id, run: result, message: runMessage(result) };
		},

		/** Resume a broadcast: send every row not yet sent (failed rows included). */
		async retry(ctx: RouteContext) {
			const input = parseInput(broadcastInputs.retry, ctx.input);
			const c = collections(ctx);
			const broadcast = await getBroadcast(c.broadcasts, input.id);
			if (!broadcast) throw GatheringError.notFound("Broadcast not found.");
			if (!(await unsentRecipients(c.broadcastRecipients, input.id)).length) {
				throw GatheringError.badRequest("Nothing left to retry for that broadcast.");
			}
			if (broadcast.channel === "email") requireEmail(ctx);
			const session = broadcast.channel === "dm" ? await dmSession(ctx, dmPds) : null;

			const claim = await claimRun(c.broadcasts, input.id, now());
			if (!claim.ok) {
				if (claim.reason === "missing") throw GatheringError.notFound("Broadcast not found.");
				throw GatheringError.conflict("This broadcast is already sending. Try again in a few minutes.");
			}
			const result = await execute(ctx, c, input.id, claim.run, broadcast, session);
			return { id: input.id, run: result, message: runMessage(result) };
		},
	};
}
