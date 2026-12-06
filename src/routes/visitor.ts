import type { RouteContext, StorageCollection } from "emdash";
import { PluginRouteError } from "emdash";
import { z } from "astro/zod";

import { verifiedHandleFor } from "../appview.js";
import { getActiveForm } from "../forms/store.js";
import { type Gate, registrationGate } from "../gate.js";
import { didFromUser, type Tier, viewerTier } from "../identity.js";
import { matchInvite } from "../invites.js";
import { confirmRegistration, declineRegistration, getRegistration } from "../registrations.js";
import type { Invite, Registration, StoredForm } from "../storage.js";

export const registerInput = z.object({ answers: z.record(z.string(), z.unknown()) });
export const declineInput = z.object({}).passthrough();

export interface MeResponse {
	did: string;
	handle: string | null;
	tier: Tier;
	invited: boolean;
	latePass: boolean;
	gate: Gate | null;
	form: { id: string; definition: StoredForm } | null;
	registration: Registration | null;
}

function collections(ctx: RouteContext) {
	return {
		invites: ctx.storage.invites as StorageCollection<Invite>,
		forms: ctx.storage.forms as StorageCollection<StoredForm>,
		registrations: ctx.storage.registrations as StorageCollection<Registration>,
	};
}

/** The signed-in atproto visitor's DID; anything else is a 401. */
function requireVisitor(ctx: RouteContext, siteGuests: boolean): string {
	const did = didFromUser(ctx.user, { siteGuests });
	if (!did) throw PluginRouteError.unauthorized("Sign in with your atproto account.");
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
		if (!active) throw PluginRouteError.notFound("Registration isn't open.");
		return active;
	}

	async function requireInvited(ctx: RouteContext) {
		const who = await lookup(ctx, siteGuests);
		if (!who.invited && !who.latePass) throw PluginRouteError.forbidden("You're not on the invite list.");
		return who;
	}

	return {
		async me(ctx: RouteContext): Promise<MeResponse> {
			const who = await lookup(ctx, siteGuests);
			const tier = viewerTier(ctx.user?.role ?? null, who.invited || who.latePass);
			if (tier === "public") {
				return { ...who, tier, gate: null, form: null, registration: null };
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
			};
		},

		async register(ctx: RouteContext): Promise<{ registration: Registration }> {
			const who = await requireInvited(ctx);
			const active = await requireOpenForm(ctx);
			const at = now();
			const gate = registrationGate({ deadline: active.form.settings.deadline, now: at, latePass: who.latePass });
			if (!gate.open) throw PluginRouteError.forbidden("Registration closed.");
			const { answers } = registerInput.parse(ctx.input);
			const res = await confirmRegistration(collections(ctx).registrations, {
				did: who.did,
				handle: who.handle,
				formId: active.id,
				form: active.form,
				raw: answers,
				now: at.toISOString(),
			});
			if (!res.ok) throw PluginRouteError.badRequest("Check the highlighted fields.", { errors: res.errors });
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
