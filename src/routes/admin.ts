import type { RouteContext, StorageCollection } from "emdash";
import { pluginResponse } from "emdash/plugin";
import * as v from "valibot";

import { registrationsCsv } from "../csv.js";
import { GatheringError } from "../errors.js";
import { parseFormDefinition } from "../forms/schema.js";
import { activateForm, getActiveForm, getForm, listForms, saveForm } from "../forms/store.js";
import { importBuildtreat } from "../import.js";
import { tombstones } from "../site/tombstones.js";
import { addInvites, listInvites, removeInvite } from "../invites.js";
import { isDid } from "../identity.js";
import { editRegistration, listRegistrations, registrationCounts } from "../registrations.js";
import type { Featured, Invite, Photo, Registration, Section, StoredForm, WaitlistEntry } from "../storage.js";
import { integer, object, parseInput, record, text } from "../validation.js";
import { listWaitlist, promoteWaitlistEntry, removeWaitlistEntry, waitlistCounts } from "../waitlist.js";

const nonEmpty = v.pipe(v.string(), v.minLength(1));
const kind = v.picklist(["allow", "latePass"]);
const formRef = object({ formId: v.optional(nonEmpty) });
const waitlistRef = object({ did: v.pipe(v.string(), v.maxLength(400), v.check(isDid, "Not a DID.")) });
const maxText = (max: number) => v.pipe(v.string(), v.maxLength(max));
const pixels = v.pipe(integer, v.minValue(1), v.maxValue(20_000));
/** Up to 5000 rows of one table in a buildtreat export. */
const table = <const S extends v.GenericSchema>(row: S) => v.pipe(v.array(row), v.maxLength(5000));

/** Inputs for the organizer routes, checked before each handler runs. */
export const adminInputs = {
	invitesList: object({ kind }),
	invitesAdd: object({ kind, entries: v.pipe(v.array(maxText(300)), v.maxLength(1000)) }),
	invitesRemove: object({ id: text(1, 400) }),
	waitlistPromote: waitlistRef,
	waitlistRemove: waitlistRef,
	formsGet: object({ id: nonEmpty }),
	formsSave: object({ id: v.nullable(nonEmpty), definition: v.unknown(), revision: v.nullable(v.string()) }),
	formsActivate: object({ id: nonEmpty }),
	registrationsList: formRef,
	registrationsEdit: object({ did: nonEmpty, answers: record }),
	registrationsExport: formRef,
	importData: object({
		formId: nonEmpty,
		allowlist: table(object({ handle: v.string(), did: v.nullable(v.string()) })),
		latePasses: table(object({ handle: v.string(), did: v.nullable(v.string()), granted_at: v.string() })),
		registrations: table(record),
		sections: v.optional(
			table(
				object({
					id: integer,
					title: v.string(),
					body: v.string(),
					visibility: v.picklist(["public", "invited", "hidden"]),
					position: integer,
					updated_at: v.string(),
					updated_by: v.string(),
					kind: v.optional(v.picklist(["section", "update"])),
					published_at: v.optional(v.nullable(v.string())),
				}),
			),
		),
		photos: v.optional(
			table(
				object({
					id: maxText(100),
					section_id: integer,
					alt: maxText(1000),
					width: pixels,
					height: pixels,
					content_type: maxText(40),
					position: integer,
					created_at: v.string(),
				}),
			),
		),
		featured: v.optional(
			table(
				object({
					did: maxText(400),
					blurb: maxText(1000),
					shown: v.picklist([0, 1]),
					position: integer,
					updated_at: v.string(),
				}),
			),
		),
		waitlist: v.optional(
			table(
				object({
					did: maxText(400),
					handle: v.nullable(maxText(300)),
					email: maxText(1000),
					created_at: maxText(100),
					promoted_at: v.nullable(maxText(100)),
				}),
			),
		),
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
		if (!found) throw GatheringError.notFound("Form not found.");
		return { id: found.id, form: found.form };
	}
	const active = await getActiveForm(forms, ctx.kv);
	if (!active) throw GatheringError.notFound("No registration form is active.");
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
			const input = parseInput(adminInputs.invitesList, ctx.input);
			return { invites: await listInvites(collections(ctx).invites, input.kind) };
		},
		async invitesAdd(ctx: RouteContext) {
			const input = parseInput(adminInputs.invitesAdd, ctx.input);
			return addInvites(collections(ctx).invites, input.kind, input.entries, now());
		},
		async invitesRemove(ctx: RouteContext) {
			const input = parseInput(adminInputs.invitesRemove, ctx.input);
			return { removed: await removeInvite(collections(ctx).invites, input.id) };
		},

		async waitlistList(ctx: RouteContext) {
			const entries = await listWaitlist(collections(ctx).waitlist);
			return { entries, counts: waitlistCounts(entries) };
		},
		/** Adds an allow invite by DID (unless the DID holds one) and marks the entry promoted. */
		async waitlistPromote(ctx: RouteContext) {
			const input = parseInput(adminInputs.waitlistPromote, ctx.input);
			const res = await promoteWaitlistEntry(collections(ctx), input.did, now());
			if (!res) throw GatheringError.notFound("Not on the waitlist.");
			return res;
		},
		/** Takes the entry off the list; any invite stays. */
		async waitlistRemove(ctx: RouteContext) {
			const input = parseInput(adminInputs.waitlistRemove, ctx.input);
			return { removed: await removeWaitlistEntry(collections(ctx).waitlist, input.did) };
		},

		async formsList(ctx: RouteContext) {
			const forms = await listForms(collections(ctx).forms);
			const active = await getActiveForm(collections(ctx).forms, ctx.kv);
			return { forms, activeFormId: active?.id ?? null };
		},
		async formsGet(ctx: RouteContext) {
			const input = parseInput(adminInputs.formsGet, ctx.input);
			const found = await getForm(collections(ctx).forms, input.id);
			if (!found) throw GatheringError.notFound("Form not found.");
			return found;
		},
		async formsSave(ctx: RouteContext) {
			const input = parseInput(adminInputs.formsSave, ctx.input);
			const definition = parseFormDefinition(input.definition);
			return saveForm(collections(ctx).forms, input.id, definition, now(), input.revision);
		},
		async formsActivate(ctx: RouteContext) {
			const input = parseInput(adminInputs.formsActivate, ctx.input);
			await activateForm(collections(ctx).forms, ctx.kv, input.id, now());
			return { activeFormId: input.id };
		},

		async registrationsList(ctx: RouteContext) {
			const input = parseInput(adminInputs.registrationsList, ctx.input ?? {});
			const { id, form } = await resolveForm(ctx, input.formId);
			const registrations = await listRegistrations(collections(ctx).registrations, id);
			return { formId: id, form, registrations, counts: registrationCounts(registrations) };
		},
		async registrationsEdit(ctx: RouteContext) {
			const input = parseInput(adminInputs.registrationsEdit, ctx.input);
			const { registrations } = collections(ctx);
			const existing = await registrations.get(input.did);
			if (!existing) throw GatheringError.notFound("Registration not found.");
			const { form } = await resolveForm(ctx, existing.formId);
			const res = await editRegistration(registrations, { did: input.did, form, raw: input.answers, now: now() });
			if (!res.ok) throw GatheringError.badRequest("Check the highlighted fields.", { errors: res.errors });
			return { registration: res.registration };
		},
		async registrationsExport(ctx: RouteContext) {
			const input = parseInput(adminInputs.registrationsExport, ctx.input ?? {});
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
			const input = parseInput(adminInputs.importData, ctx.input);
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
