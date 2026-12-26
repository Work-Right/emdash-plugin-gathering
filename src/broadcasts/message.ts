import type { RouteContext } from "emdash";
import * as v from "valibot";

import { GatheringError } from "../errors.js";
import { isDid } from "../identity.js";
import { createDmSession, DM_MAX_GRAPHEMES, type DmSession, graphemeCount, resolveHandle, sendDm } from "../messaging/bsky-dm.js";
import { broadcastHtml } from "../messaging/email-html.js";
import { type EmailAccess, isEmail, sendEmail } from "../messaging/email.js";
import { readDmConfig } from "../settings.js";
import { object, trimmed } from "../validation.js";
import { type Channel, CHANNELS } from "./audiences.js";

/**
 * What both builds do with one message: check it, and send it to the organizer
 * first. Apart from the broadcast routes, which send a whole run in one request
 * and would only take up room in the sandboxed build.
 */

export const messageFields = { channel: v.picklist(CHANNELS), subject: v.optional(trimmed(0, 300)), body: trimmed(0, 20_000) };
export const testInput = object({ ...messageFields, to: trimmed(1, 320) });

const notConfigured = (what: string) => new GatheringError("NOT_CONFIGURED", `${what} is not configured yet.`, 503);
const upstream = (message: string) => new GatheringError("UPSTREAM_FAILED", message, 502);
const describe = (r: { code: string; detail?: string }) => `${r.code}${r.detail ? `: ${r.detail}` : ""}`;

/** Subject and body rules per channel; returns the subject to store. */
export function checkMessage(ch: Channel, input: { subject?: string | undefined; body: string }): string {
	if (ch === "email") {
		if (!input.subject || !input.body) throw GatheringError.badRequest("Subject and body are both required.");
		return input.subject;
	}
	if (!input.body) throw GatheringError.badRequest("Write the message first.");
	const n = graphemeCount(input.body);
	if (n > DM_MAX_GRAPHEMES) {
		throw GatheringError.badRequest(`DMs max out at ${DM_MAX_GRAPHEMES} characters; this one is ${n}.`);
	}
	return "";
}

export async function requireDmConfig(ctx: RouteContext, dmPds: string) {
	const cfg = await readDmConfig(ctx.settings, dmPds);
	if (!cfg || !ctx.http) throw notConfigured("Bluesky DM sending");
	return cfg;
}

/** Sign in as the DM sender; 503 when unset, 502 when the PDS says no. */
export async function dmSession(ctx: RouteContext, dmPds: string): Promise<DmSession> {
	const cfg = await requireDmConfig(ctx, dmPds);
	const res = await createDmSession(ctx.http, cfg);
	if (!res.ok) throw upstream(`Couldn't sign in to the DM account (${describe(res)}).`);
	return res.session;
}

export function requireEmail(ctx: RouteContext): EmailAccess {
	if (!ctx.email) throw notConfigured("Email");
	return ctx.email;
}

/** One message to the organizer's own address or handle; nothing is recorded. */
export async function sendTest(ctx: RouteContext, input: v.InferOutput<typeof testInput>, dmPds: string): Promise<{ message: string }> {
	const subj = checkMessage(input.channel, input);
	if (input.channel === "email") {
		if (!isEmail(input.to)) throw GatheringError.badRequest("Enter a valid test address.");
		const res = await sendEmail(requireEmail(ctx), {
			to: input.to,
			subject: subj,
			text: input.body,
			html: broadcastHtml(subj, input.body),
		});
		if (!res.ok) throw upstream(`Test send failed (${describe(res)}).`);
		return { message: `Test sent to ${input.to}.` };
	}
	const session = await dmSession(ctx, dmPds);
	const http = ctx.http!;
	let did = input.to;
	if (!isDid(did)) {
		const resolved = await resolveHandle(http, session, input.to);
		if (!resolved.ok && !resolved.retryable) {
			throw GatheringError.badRequest(`Couldn't resolve ${input.to} to an account.`);
		}
		if (!resolved.ok) throw upstream(`Couldn't resolve ${input.to} (${describe(resolved)}).`);
		did = resolved.did;
	}
	const res = await sendDm(http, session, did, input.body);
	if (!res.ok) throw upstream(`Test DM failed (${describe(res)}).`);
	return { message: `Test DM sent to ${input.to}.` };
}
