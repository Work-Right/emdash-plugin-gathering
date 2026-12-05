import type { StorageCollection } from "emdash";

import type { AnswerValue, Answers } from "./forms/types.js";
import { isDid, normalizeHandle } from "./identity.js";
import { inviteId } from "./invites.js";
import type { Invite, Registration } from "./storage.js";

/**
 * One-time import from a buildtreat (SvelteKit + D1) deployment: rows of the
 * `allowlist`, `late_passes` and `registrations` tables as JSON. Registration
 * columns map 1:1 to answer names, so the site's seed form must use these names.
 */
export interface BuildtreatExport {
	/** The plugin form these registrations answered. */
	formId: string;
	allowlist: Array<{ handle: string; did: string | null }>;
	latePasses: Array<{ handle: string; did: string | null; granted_at: string }>;
	registrations: Array<Record<string, unknown>>;
}

/** Text columns copied as answers (`""` becomes null). */
const TEXT_COLUMNS = [
	"name",
	"email",
	"phone",
	"emergency_name",
	"emergency_phone",
	"dietary_other",
	"accessibility",
	"notes",
	"travel_arrival",
	"travel_departure",
	"travel_mode",
	"travel_details",
	"support_need",
] as const;

function text(v: unknown): string | null {
	if (typeof v === "number") return String(v);
	if (typeof v !== "string") return null;
	const s = v.trim();
	return s === "" ? null : s;
}

function stringList(v: unknown): string[] | null {
	if (typeof v !== "string") return null;
	try {
		const parsed: unknown = JSON.parse(v);
		return Array.isArray(parsed) && parsed.every((x) => typeof x === "string") ? parsed : null;
	} catch {
		return null;
	}
}

function toRegistration(
	row: Record<string, unknown>,
	did: string,
	formId: string,
	notes: string[],
): Registration {
	const answers: Answers = {};
	for (const col of TEXT_COLUMNS) answers[col] = text(row[col]);

	const dietary = row.dietary === null || row.dietary === undefined ? [] : stringList(row.dietary);
	if (dietary === null) notes.push(`${did}: dietary was not a JSON array; imported as empty`);
	answers.dietary = dietary ?? [];

	const amount = typeof row.support_amount === "number" && Number.isFinite(row.support_amount) ? row.support_amount : null;
	answers.support_amount = amount;
	const contingent: AnswerValue =
		row.support_contingent === 1 || row.support_contingent === true
			? "yes"
			: row.support_contingent === 0 || row.support_contingent === false
				? "no"
				: null;
	answers.support_contingent = contingent;

	const agreements: Record<string, string> = {};
	const waiver = text(row.waiver_version);
	const coc = text(row.coc_version);
	if (waiver) agreements.waiver = waiver;
	if (coc) agreements.coc = coc;

	let status: Registration["status"];
	if (row.status === "confirmed" || row.status === "declined") {
		status = row.status;
	} else {
		status = "declined";
		notes.push(`${did}: unknown status ${JSON.stringify(row.status)} imported as declined`);
	}

	const createdAt = text(row.created_at) ?? new Date(0).toISOString();
	return {
		did,
		handle: text(row.handle) ? normalizeHandle(text(row.handle)!) : null,
		formId,
		formVersion: 1,
		status,
		answers,
		agreements,
		agreedAt: text(row.agreed_at),
		createdAt,
		updatedAt: text(row.updated_at) ?? createdAt,
	};
}

export async function importBuildtreat(
	storage: { invites: StorageCollection<Invite>; registrations: StorageCollection<Registration> },
	input: BuildtreatExport,
	now: string,
): Promise<{ invites: number; latePasses: number; registrations: number; notes: string[] }> {
	const notes: string[] = [];
	const invite = (kind: Invite["kind"], handle: string, did: string | null, createdAt: string) => {
		const h = normalizeHandle(handle);
		return { id: inviteId(kind, h), data: { kind, handle: h, did: did && isDid(did) ? did : null, createdAt } };
	};

	const allow = input.allowlist.filter((r) => r.handle.trim()).map((r) => invite("allow", r.handle, r.did, now));
	const late = input.latePasses
		.filter((r) => r.handle.trim())
		.map((r) => invite("latePass", r.handle, r.did, r.granted_at || now));
	await storage.invites.putMany([...allow, ...late]);

	const regs: Array<{ id: string; data: Registration }> = [];
	for (const row of input.registrations) {
		const did = typeof row.did === "string" ? row.did : "";
		if (!isDid(did)) {
			notes.push(`skipped a registration with invalid DID ${JSON.stringify(row.did)}`);
			continue;
		}
		regs.push({ id: did, data: toRegistration(row, did, input.formId, notes) });
	}
	await storage.registrations.putMany(regs);

	return { invites: allow.length, latePasses: late.length, registrations: regs.length, notes };
}
