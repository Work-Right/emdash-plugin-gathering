import type { StorageCollection } from "emdash";

import { GatheringError } from "./errors.js";
import type { FormDefinition } from "./forms/types.js";
import { validateAnswers } from "./forms/validate.js";
import { queryAll, type Registration, type StoredForm } from "./storage.js";

type Coll = StorageCollection<Registration>;
type Result = { ok: true; registration: Registration } | { ok: false; errors: Record<string, string> };

function sameAgreements(a: Record<string, string>, b: Record<string, string>): boolean {
	const ka = Object.keys(a);
	return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

export async function getRegistration(coll: Coll, did: string): Promise<Registration | null> {
	return coll.get(did);
}

/**
 * The registrant confirms (or edits) their registration. Validates against
 * the active form; on success upserts by DID. `agreedAt` moves only when
 * the set of accepted agreement versions changes.
 */
export async function confirmRegistration(
	coll: Coll,
	args: {
		did: string;
		handle: string | null;
		formId: string;
		form: StoredForm;
		raw: Record<string, unknown>;
		now: string;
	},
): Promise<Result> {
	const { answers, agreements, errors } = validateAnswers(args.form, args.raw);
	if (Object.keys(errors).length > 0) return { ok: false, errors };

	const existing = await coll.get(args.did);
	const agreementsChanged = !existing || !sameAgreements(existing.agreements, agreements);
	const registration: Registration = {
		did: args.did,
		handle: args.handle ?? existing?.handle ?? null,
		formId: args.formId,
		formVersion: args.form.version,
		status: "confirmed",
		answers,
		agreements,
		agreedAt: agreementsChanged ? args.now : (existing?.agreedAt ?? args.now),
		createdAt: existing?.createdAt ?? args.now,
		updatedAt: args.now,
	};
	await coll.put(args.did, registration);
	return { ok: true, registration };
}

/** The registrant can't make it. Keeps any earlier answers and agreements. */
export async function declineRegistration(
	coll: Coll,
	args: { did: string; handle: string | null; formId: string; form: StoredForm; now: string },
): Promise<Registration> {
	const existing = await coll.get(args.did);
	const registration: Registration = {
		did: args.did,
		handle: args.handle ?? existing?.handle ?? null,
		formId: args.formId,
		formVersion: existing?.formVersion ?? args.form.version,
		status: "declined",
		answers: existing?.answers ?? {},
		agreements: existing?.agreements ?? {},
		agreedAt: existing?.agreedAt ?? null,
		createdAt: existing?.createdAt ?? args.now,
		updatedAt: args.now,
	};
	await coll.put(args.did, registration);
	return registration;
}

/**
 * Organizer correction of someone's answers. Agreements are neither required
 * nor changed, and status never moves: only the registrant confirms or
 * declines, and only the registrant accepts the waiver. On a declined
 * registration, required fields may stay empty (the guest never filled the
 * form in), but answers given must still be valid. Edits patch: keys left
 * out keep their stored answers; send "" or null to clear one.
 *
 * `only` is for an editor that shows a long form in parts: problems with other
 * questions don't block the save, and their stored answers stay exactly as
 * they are, unless this save hides the question: hidden answers are always
 * dropped. `pending` lists those problems.
 */
export async function editRegistration(
	coll: Coll,
	args: { did: string; form: FormDefinition; raw: Record<string, unknown>; now: string; only?: ReadonlySet<string> },
): Promise<Result & { pending?: Record<string, string> }> {
	const existing = await coll.get(args.did);
	if (!existing) throw GatheringError.notFound("Registration not found.");
	const { only } = args;
	const { answers, errors: all } = validateAnswers(args.form, { ...existing.answers, ...args.raw }, {
		skipAgreements: true,
		skipRequired: existing.status === "declined",
	});
	const errors = Object.fromEntries(Object.entries(all).filter(([name]) => !only || only.has(name)));
	const pending = Object.fromEntries(Object.entries(all).filter(([name]) => only && !only.has(name)));
	if (Object.keys(errors).length > 0) return { ok: false, errors };
	if (only) {
		for (const name of Object.keys(answers)) if (!only.has(name)) answers[name] = Object.hasOwn(existing.answers, name) ? existing.answers[name]! : null;
	}
	const registration: Registration = { ...existing, answers, updatedAt: args.now };
	await coll.put(args.did, registration);
	return { ok: true, registration, ...(only ? { pending } : {}) };
}

export async function listRegistrations(coll: Coll, formId: string): Promise<Registration[]> {
	const rows = await queryAll(coll, { where: { formId }, orderBy: { updatedAt: "asc" } });
	return rows.map((r) => r.data);
}

export function registrationCounts(regs: Registration[]): { confirmed: number; declined: number } {
	let confirmed = 0;
	let declined = 0;
	for (const r of regs) {
		if (r.status === "confirmed") confirmed++;
		else declined++;
	}
	return { confirmed, declined };
}
