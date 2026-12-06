import type { RouteContext, StorageCollection } from "emdash";
import { PluginRouteError } from "emdash";
import { z } from "astro/zod";

import { AUDIENCES, audienceCounts, buildPeople, CHANNELS, type Channel, type Person, recipientsFor, resolveExtras } from "../broadcasts/audiences.js";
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
import { getActiveForm } from "../forms/store.js";
import { isDid } from "../identity.js";
import { createDmSession, DM_MAX_GRAPHEMES, type DmSession, graphemeCount, resolveHandle, sendDm } from "../messaging/bsky-dm.js";
import { broadcastHtml } from "../messaging/email-html.js";
import { isEmail, sendEmail } from "../messaging/email.js";
import type { SendResult } from "../messaging/result.js";
import { DEFAULT_DM_PDS, readDmConfig } from "../settings.js";
import { type Broadcast, type BroadcastRecipient, type Invite, queryAll, type Registration, type StoredForm, type WaitlistEntry } from "../storage.js";
import { listRegistrations } from "../registrations.js";

const channel = z.enum(CHANNELS);
const body = z.string().trim().max(20_000);
const subject = z.string().trim().max(300);

/** zod inputs for the broadcast routes (also passed to definePlugin). */
export const broadcastInputs = {
	audiences: z.object({}).passthrough(),
	list: z.object({}).passthrough(),
	test: z.object({ channel, to: z.string().trim().min(1).max(320), subject: subject.optional(), body }),
	send: z.object({
		channel,
		audience: z.enum(AUDIENCES).nullable(),
		extras: z.array(z.string().max(320)).max(500),
		subject: subject.optional(),
		body,
		/**
		 * Idempotency key, one per compose: becomes the broadcast id, so a
		 * double click or a resubmit is a 409 instead of a second delivery.
		 */
		requestId: z
			.string()
			.regex(/^[A-Za-z0-9_-]{8,100}$/, "requestId must be 8-100 letters, digits, _ or -.")
			.optional(),
	}),
	retry: z.object({ id: z.string().min(1).max(100) }),
	get: z.object({ id: z.string().min(1).max(100) }),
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

const notConfigured = (what: string) => new PluginRouteError("NOT_CONFIGURED", `${what} is not configured yet.`, 503);
const upstream = (message: string) => new PluginRouteError("UPSTREAM_FAILED", message, 502);
const describe = (r: { code: string; detail?: string }) => `${r.code}${r.detail ? `: ${r.detail}` : ""}`;

/** Subject and body rules per channel; returns the subject to store. */
function checkMessage(ch: Channel, input: { subject?: string | undefined; body: string }): string {
	if (ch === "email") {
		if (!input.subject || !input.body) throw PluginRouteError.badRequest("Subject and body are both required.");
		return input.subject;
	}
	if (!input.body) throw PluginRouteError.badRequest("Write the message first.");
	const n = graphemeCount(input.body);
	if (n > DM_MAX_GRAPHEMES) {
		throw PluginRouteError.badRequest(`DMs max out at ${DM_MAX_GRAPHEMES} characters; this one is ${n}.`);
	}
	return "";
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

	async function requireDmConfig(ctx: RouteContext) {
		const cfg = await readDmConfig(ctx.settings, dmPds);
		if (!cfg || !ctx.http) throw notConfigured("Bluesky DM sending");
		return cfg;
	}

	/** Sign in as the DM sender; 503 when unset, 502 when the PDS says no. */
	async function dmSession(ctx: RouteContext): Promise<DmSession> {
		const cfg = await requireDmConfig(ctx);
		const res = await createDmSession(ctx.http, cfg);
		if (!res.ok) throw upstream(`Couldn't sign in to the DM account (${describe(res)}).`);
		return res.session;
	}

	function requireEmail(ctx: RouteContext) {
		if (!ctx.email) throw notConfigured("Email");
		return ctx.email;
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
			const input = broadcastInputs.get.parse(ctx.input);
			const broadcast = await getBroadcastView(collections(ctx), input.id);
			if (!broadcast) throw PluginRouteError.notFound("Broadcast not found.");
			return { broadcast };
		},

		/** One message to the organizer's own address or handle; nothing is recorded. */
		async test(ctx: RouteContext) {
			const input = broadcastInputs.test.parse(ctx.input);
			const subj = checkMessage(input.channel, input);
			if (input.channel === "email") {
				if (!isEmail(input.to)) throw PluginRouteError.badRequest("Enter a valid test address.");
				const res = await sendEmail(requireEmail(ctx), {
					to: input.to,
					subject: subj,
					text: input.body,
					html: broadcastHtml(subj, input.body),
				});
				if (!res.ok) throw upstream(`Test send failed (${describe(res)}).`);
				return { message: `Test sent to ${input.to}.` };
			}
			const session = await dmSession(ctx);
			const http = ctx.http!;
			let did = input.to;
			if (!isDid(did)) {
				const resolved = await resolveHandle(http, session, input.to);
				if (!resolved.ok && !resolved.retryable) {
					throw PluginRouteError.badRequest(`Couldn't resolve ${input.to} to an account.`);
				}
				if (!resolved.ok) throw upstream(`Couldn't resolve ${input.to} (${describe(resolved)}).`);
				did = resolved.did;
			}
			const res = await sendDm(http, session, did, input.body);
			if (!res.ok) throw upstream(`Test DM failed (${describe(res)}).`);
			return { message: `Test DM sent to ${input.to}.` };
		},

		/** Snapshot the recipients, then send in order. */
		async send(ctx: RouteContext) {
			const input = broadcastInputs.send.parse(ctx.input);
			const subj = checkMessage(input.channel, input);
			if (input.channel === "email") requireEmail(ctx);
			else await requireDmConfig(ctx);

			const people = await loadPeople(ctx);
			const extras = resolveExtras(input.extras, people, input.channel);
			if (!extras.ok) {
				throw PluginRouteError.badRequest(`Can't send to: ${extras.bad.join(", ")}.`, { bad: extras.bad });
			}
			const recipients = recipientsFor(input.audience, people, extras.recipients, input.channel);
			if (!recipients.length) {
				throw PluginRouteError.badRequest(
					input.channel === "email" ? "Nobody with an email address to send to." : "Nobody to send to.",
				);
			}
			// Sign in before snapshotting, so a bad app password doesn't leave a
			// broadcast with every row pending.
			const session = input.channel === "dm" ? await dmSession(ctx) : null;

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
			if (!created) throw PluginRouteError.conflict("This broadcast was already sent.");
			const { id, run } = created;
			const result = await execute(ctx, c, id, run, broadcast, session);
			return { id, run: result, message: runMessage(result) };
		},

		/** Resume a broadcast: send every row not yet sent (failed rows included). */
		async retry(ctx: RouteContext) {
			const input = broadcastInputs.retry.parse(ctx.input);
			const c = collections(ctx);
			const broadcast = await getBroadcast(c.broadcasts, input.id);
			if (!broadcast) throw PluginRouteError.notFound("Broadcast not found.");
			if (!(await unsentRecipients(c.broadcastRecipients, input.id)).length) {
				throw PluginRouteError.badRequest("Nothing left to retry for that broadcast.");
			}
			if (broadcast.channel === "email") requireEmail(ctx);
			const session = broadcast.channel === "dm" ? await dmSession(ctx) : null;

			const claim = await claimRun(c.broadcasts, input.id, now());
			if (!claim.ok) {
				if (claim.reason === "missing") throw PluginRouteError.notFound("Broadcast not found.");
				throw PluginRouteError.conflict("This broadcast is already sending. Try again in a few minutes.");
			}
			const result = await execute(ctx, c, input.id, claim.run, broadcast, session);
			return { id: input.id, run: result, message: runMessage(result) };
		},
	};
}
