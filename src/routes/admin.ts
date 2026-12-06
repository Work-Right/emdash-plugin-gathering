import type { RouteContext, StorageCollection } from "emdash";
import { PluginRouteError, pluginResponse } from "emdash";
import { z } from "astro/zod";

import { registrationsCsv } from "../csv.js";
import { parseFormDefinition } from "../forms/schema.js";
import { activateForm, getActiveForm, getForm, listForms, saveForm } from "../forms/store.js";
import { importBuildtreat } from "../import.js";
import { tombstones } from "../site/tombstones.js";
import { addInvites, listInvites, removeInvite } from "../invites.js";
import { isDid } from "../identity.js";
import { editRegistration, listRegistrations, registrationCounts } from "../registrations.js";
import type { Featured, Invite, Photo, Registration, Section, StoredForm, WaitlistEntry } from "../storage.js";
import { listWaitlist, promoteWaitlistEntry, removeWaitlistEntry, waitlistCounts } from "../waitlist.js";

const kind = z.enum(["allow", "latePass"]);
const formRef = z.object({ formId: z.string().min(1).optional() });
const waitlistRef = z.object({ did: z.string().max(400).refine(isDid, "Not a DID.") });

/** zod inputs for the organizer routes (also passed to definePlugin). */
export const adminInputs = {
	invitesList: z.object({ kind }),
	invitesAdd: z.object({ kind, entries: z.array(z.string().max(300)).max(1000) }),
	invitesRemove: z.object({ id: z.string().min(1).max(400) }),
	waitlistList: z.object({}).passthrough(),
	waitlistPromote: waitlistRef,
	waitlistRemove: waitlistRef,
	formsList: z.object({}).passthrough(),
	formsGet: z.object({ id: z.string().min(1) }),
	formsSave: z.object({ id: z.string().min(1).nullable(), definition: z.unknown(), revision: z.string().nullable() }),
	formsActivate: z.object({ id: z.string().min(1) }),
	registrationsList: formRef,
	registrationsEdit: z.object({ did: z.string().min(1), answers: z.record(z.string(), z.unknown()) }),
	registrationsExport: formRef,
	importData: z.object({
		formId: z.string().min(1),
		allowlist: z.array(z.object({ handle: z.string(), did: z.string().nullable() })).max(5000),
		latePasses: z.array(z.object({ handle: z.string(), did: z.string().nullable(), granted_at: z.string() })).max(5000),
		registrations: z.array(z.record(z.string(), z.unknown())).max(5000),
		sections: z
			.array(
				z.object({
					id: z.number().int(),
					title: z.string(),
					body: z.string(),
					visibility: z.enum(["public", "invited", "hidden"]),
					position: z.number().int(),
					updated_at: z.string(),
					updated_by: z.string(),
					kind: z.enum(["section", "update"]).optional(),
					published_at: z.string().nullable().optional(),
				}),
			)
			.max(5000)
			.optional(),
		photos: z
			.array(
				z.object({
					id: z.string().max(100),
					section_id: z.number().int(),
					alt: z.string().max(1000),
					width: z.number().int().positive().max(20_000),
					height: z.number().int().positive().max(20_000),
					content_type: z.string().max(40),
					position: z.number().int(),
					created_at: z.string(),
				}),
			)
			.max(5000)
			.optional(),
		featured: z
			.array(
				z.object({
					did: z.string().max(400),
					blurb: z.string().max(1000),
					shown: z.union([z.literal(0), z.literal(1)]),
					position: z.number().int(),
					updated_at: z.string(),
				}),
			)
			.max(5000)
			.optional(),
		waitlist: z
			.array(
				z.object({
					did: z.string().max(400),
					handle: z.string().max(300).nullable(),
					email: z.string().max(1000),
					created_at: z.string().max(100),
					promoted_at: z.string().max(100).nullable(),
				}),
			)
			.max(5000)
			.optional(),
	}),
};

function collections(ctx: RouteContext) {
	return {
		invites: ctx.storage.invites as StorageCollection<Invite>,
		forms: ctx.storage.forms as StorageCollection<StoredForm>,
		registrations: ctx.storage.registrations as StorageCollection<Registration>,
		waitlist: ctx.storage.waitlist as StorageCollection<WaitlistEntry>,
	};
}

/** The requested form, or the active one when none is named. */
async function resolveForm(ctx: RouteContext, formId: string | undefined) {
	const { forms } = collections(ctx);
	if (formId) {
		const found = await getForm(forms, formId);
		if (!found) throw PluginRouteError.notFound("Form not found.");
		return { id: found.id, form: found.form };
	}
	const active = await getActiveForm(forms, ctx.kv);
	if (!active) throw PluginRouteError.notFound("No registration form is active.");
	return active;
}

/**
 * Organizer routes. Registered without `permission`, so EmDash requires
 * `plugins:manage` (Admin): registrant data never reaches Editors.
 */
export function createAdminHandlers(opts: { now?: () => Date } = {}) {
	const now = () => (opts.now ?? (() => new Date()))().toISOString();

	return {
		async invitesList(ctx: RouteContext) {
			const input = adminInputs.invitesList.parse(ctx.input);
			return { invites: await listInvites(collections(ctx).invites, input.kind) };
		},
		async invitesAdd(ctx: RouteContext) {
			const input = adminInputs.invitesAdd.parse(ctx.input);
			return addInvites(collections(ctx).invites, input.kind, input.entries, now());
		},
		async invitesRemove(ctx: RouteContext) {
			const input = adminInputs.invitesRemove.parse(ctx.input);
			return { removed: await removeInvite(collections(ctx).invites, input.id) };
		},

		async waitlistList(ctx: RouteContext) {
			const entries = await listWaitlist(collections(ctx).waitlist);
			return { entries, counts: waitlistCounts(entries) };
		},
		/** Adds an allow invite by DID (unless the DID holds one) and marks the entry promoted. */
		async waitlistPromote(ctx: RouteContext) {
			const input = adminInputs.waitlistPromote.parse(ctx.input);
			const res = await promoteWaitlistEntry(collections(ctx), input.did, now());
			if (!res) throw PluginRouteError.notFound("Not on the waitlist.");
			return res;
		},
		/** Takes the entry off the list; any invite stays. */
		async waitlistRemove(ctx: RouteContext) {
			const input = adminInputs.waitlistRemove.parse(ctx.input);
			return { removed: await removeWaitlistEntry(collections(ctx).waitlist, input.did) };
		},

		async formsList(ctx: RouteContext) {
			const forms = await listForms(collections(ctx).forms);
			const active = await getActiveForm(collections(ctx).forms, ctx.kv);
			return { forms, activeFormId: active?.id ?? null };
		},
		async formsGet(ctx: RouteContext) {
			const input = adminInputs.formsGet.parse(ctx.input);
			const found = await getForm(collections(ctx).forms, input.id);
			if (!found) throw PluginRouteError.notFound("Form not found.");
			return found;
		},
		async formsSave(ctx: RouteContext) {
			const input = adminInputs.formsSave.parse(ctx.input);
			const definition = parseFormDefinition(input.definition);
			return saveForm(collections(ctx).forms, input.id, definition, now(), input.revision);
		},
		async formsActivate(ctx: RouteContext) {
			const input = adminInputs.formsActivate.parse(ctx.input);
			await activateForm(collections(ctx).forms, ctx.kv, input.id, now());
			return { activeFormId: input.id };
		},

		async registrationsList(ctx: RouteContext) {
			const input = adminInputs.registrationsList.parse(ctx.input ?? {});
			const { id, form } = await resolveForm(ctx, input.formId);
			const registrations = await listRegistrations(collections(ctx).registrations, id);
			return { formId: id, form, registrations, counts: registrationCounts(registrations) };
		},
		async registrationsEdit(ctx: RouteContext) {
			const input = adminInputs.registrationsEdit.parse(ctx.input);
			const { registrations } = collections(ctx);
			const existing = await registrations.get(input.did);
			if (!existing) throw PluginRouteError.notFound("Registration not found.");
			const { form } = await resolveForm(ctx, existing.formId);
			const res = await editRegistration(registrations, { did: input.did, form, raw: input.answers, now: now() });
			if (!res.ok) throw PluginRouteError.badRequest("Check the highlighted fields.", { errors: res.errors });
			return { registration: res.registration };
		},
		async registrationsExport(ctx: RouteContext) {
			const input = adminInputs.registrationsExport.parse(ctx.input ?? {});
			const { id, form } = await resolveForm(ctx, input.formId);
			const regs = await listRegistrations(collections(ctx).registrations, id);
			return pluginResponse({
				headers: {
					"content-type": "text/csv; charset=utf-8",
					"content-disposition": `attachment; filename="${form.slug}-registrations.csv"`,
				},
				body: { kind: "text", value: registrationsCsv(form, regs) },
			});
		},

		async importData(ctx: RouteContext) {
			const input = adminInputs.importData.parse(ctx.input);
			await resolveForm(ctx, input.formId);
			const { invites, registrations } = collections(ctx);
			return importBuildtreat(
				{
					invites,
					registrations,
					sections: ctx.storage.sections as StorageCollection<Section>,
					photos: ctx.storage.photos as StorageCollection<Photo>,
					featured: ctx.storage.featured as StorageCollection<Featured>,
					waitlist: collections(ctx).waitlist,
				},
				input,
				now(),
				await tombstones(ctx.kv),
			);
		},
	};
}
