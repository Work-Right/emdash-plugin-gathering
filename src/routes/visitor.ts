import type { RouteContext, StorageCollection } from "emdash";
import * as v from "valibot";

import { verifiedHandleFor } from "../appview.js";
import { GatheringError } from "../errors.js";
import { getActiveForm } from "../forms/store.js";
import { type Gate, registrationGate } from "../gate.js";
import { didFromUser, type Tier, viewerTier } from "../identity.js";
import { matchInvite } from "../invites.js";
import { confirmRegistration, declineRegistration, getRegistration } from "../registrations.js";
import type { Invite, Registration, StoredForm, WaitlistEntry } from "../storage.js";
import { looseObject, object, parseInput, record } from "../validation.js";
import { backfillHandle, getWaitlistEntry, isWaitlistEmail, joinWaitlist, markPromoted, type WaitlistState, waitlistState } from "../waitlist.js";

export const registerInput = object({ answers: record });
export const declineInput = looseObject({});
/** Length is checked after trimming, in the handler (isWaitlistEmail). */
export const waitlistJoinInput = object({ email: v.pipe(v.string(), v.maxLength(1000)) });

export interface MeResponse {
	did: string;
	handle: string | null;
	tier: Tier;
	invited: boolean;
	latePass: boolean;
	gate: Gate | null;
	form: { id: string; definition: StoredForm } | null;
	registration: Registration | null;
	/** `"member"` while the visitor has a waiting waitlist entry. */
	waitlist: WaitlistState;
}

function collections(ctx: RouteContext) {
	return {
		invites: ctx.storage.invites as StorageCollection<Invite>,
		forms: ctx.storage.forms as StorageCollection<StoredForm>,
		registrations: ctx.storage.registrations as StorageCollection<Registration>,
		waitlist: ctx.storage.waitlist as StorageCollection<WaitlistEntry>,
	};
}

/** The signed-in atproto visitor's DID; anything else is a 401. */
function requireVisitor(ctx: RouteContext, siteGuests: boolean): string {
	const did = didFromUser(ctx.user, { siteGuests });
	if (!did) throw GatheringError.unauthorized("Sign in with your atproto account.");
	return did;
}

async function lookup(ctx: RouteContext, siteGuests: boolean) {
	const did = requireVisitor(ctx, siteGuests);
	const handle = await verifiedHandleFor(ctx.http, did);
	const { invites } = collections(ctx);
	const who = { did, verifiedHandle: handle };
	const invited = await matchInvite(invites, "allow", who);
	const latePass = await matchInvite(invites, "latePass", who);
	return { did, handle, invited, latePass };
}

/** Visitor routes. `now` is injectable for tests. */
export function createVisitorHandlers(opts: { now?: () => Date; siteGuests?: boolean } = {}) {
	const now = opts.now ?? (() => new Date());
	const siteGuests = opts.siteGuests ?? false;

	async function requireOpenForm(ctx: RouteContext) {
		const { forms } = collections(ctx);
		const active = await getActiveForm(forms, ctx.kv);
		if (!active) throw GatheringError.notFound("Registration isn't open.");
		return active;
	}

	async function requireInvited(ctx: RouteContext) {
		const who = await lookup(ctx, siteGuests);
		if (!who.invited && !who.latePass) throw GatheringError.forbidden("You're not on the invite list.");
		return who;
	}

	return {
		async me(ctx: RouteContext): Promise<MeResponse> {
			const who = await lookup(ctx, siteGuests);
			const tier = viewerTier(ctx.user?.role ?? null, who.invited || who.latePass);
			const { waitlist: waitlistColl } = collections(ctx);
			const entry = await getWaitlistEntry(waitlistColl, who.did);
			if (entry && who.handle && entry.handle !== who.handle) await backfillHandle(waitlistColl, who.did, who.handle);
			const isIn = who.invited || who.latePass;
			// Invited some other way than Promote (e.g. added to the allowlist by
			// handle): they're in, so the entry stops counting as waiting.
			if (isIn && entry?.status === "waiting") await markPromoted(waitlistColl, who.did, now().toISOString());
			const waitlist: WaitlistState = isIn ? "none" : waitlistState(entry);
			if (tier === "public") {
				return { ...who, tier, gate: null, form: null, registration: null, waitlist };
			}
			const { forms, registrations } = collections(ctx);
			const active = await getActiveForm(forms, ctx.kv);
			const gate = active
				? registrationGate({ deadline: active.form.settings.deadline, now: now(), latePass: who.latePass })
				: null;
			return {
				...who,
				tier,
				gate,
				form: active ? { id: active.id, definition: active.form } : null,
				registration: await getRegistration(registrations, who.did),
				waitlist,
			};
		},

		/**
		 * Ask in: only for a signed-in guest with no invite and no late pass
		 * (buildtreat #84: an invited guest gets a 409, never a row). Rejoining
		 * updates the email. The handle stored is the appview-verified one.
		 */
		async waitlistJoin(ctx: RouteContext): Promise<{ waitlist: WaitlistState; entry: WaitlistEntry }> {
			const who = await lookup(ctx, siteGuests);
			const alreadyInvited = () => GatheringError.conflict("You're already invited.");
			if (who.invited || who.latePass) throw alreadyInvited();
			const parsed = v.safeParse(waitlistJoinInput, ctx.input ?? {});
			const email = parsed.success ? parsed.output.email.trim() : "";
			if (!isWaitlistEmail(email)) throw GatheringError.badRequest("Enter a valid email so we can reach you.");
			const { invites, waitlist } = collections(ctx);
			const visitorWho = { did: who.did, verifiedHandle: who.handle };
			const entry = await joinWaitlist(waitlist, {
				did: who.did,
				handle: who.handle,
				email,
				now: now().toISOString(),
				isInvited: async () => (await matchInvite(invites, "allow", visitorWho)) || (await matchInvite(invites, "latePass", visitorWho)),
			});
			if (!entry) throw alreadyInvited();
			return { waitlist: waitlistState(entry), entry };
		},

		async register(ctx: RouteContext): Promise<{ registration: Registration }> {
			const who = await requireInvited(ctx);
			const active = await requireOpenForm(ctx);
			const at = now();
			const gate = registrationGate({ deadline: active.form.settings.deadline, now: at, latePass: who.latePass });
			if (!gate.open) throw GatheringError.forbidden("Registration closed.");
			const { answers } = parseInput(registerInput, ctx.input);
			const res = await confirmRegistration(collections(ctx).registrations, {
				did: who.did,
				handle: who.handle,
				formId: active.id,
				form: active.form,
				raw: answers,
				now: at.toISOString(),
			});
			if (!res.ok) throw GatheringError.badRequest("Check the highlighted fields.", { errors: res.errors });
			return { registration: res.registration };
		},

		/** Declines stay open after the deadline: we always want to know. */
		async decline(ctx: RouteContext): Promise<{ registration: Registration }> {
			const who = await requireInvited(ctx);
			const active = await requireOpenForm(ctx);
			const registration = await declineRegistration(collections(ctx).registrations, {
				did: who.did,
				handle: who.handle,
				formId: active.id,
				form: active.form,
				now: now().toISOString(),
			});
			return { registration };
		},
	};
}
