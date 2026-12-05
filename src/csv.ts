import { allFields } from "./forms/conditions.js";
import type { AnswerValue, FormDefinition } from "./forms/types.js";
import type { Registration } from "./storage.js";

type Cell = string | number | null;

/**
 * RFC 4180-style cell. Registrant-controlled text that starts with a formula
 * trigger (= + - @ tab CR) gets a leading apostrophe so the export can't run
 * formulas when opened in a spreadsheet. Ported from buildtreat's organizer CSV.
 */
function cell(v: Cell): string {
	if (v === null) return "";
	let s = String(v);
	if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
	return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: Cell[][]): string {
	return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

function answerCell(v: AnswerValue | undefined): Cell {
	if (v === undefined || v === null) return null;
	if (Array.isArray(v)) return v.join("; ");
	if (typeof v === "boolean") return v ? "yes" : "no";
	return v;
}

/** One row per registration; answer columns follow the form, in order. */
export function registrationsCsv(form: FormDefinition, regs: Registration[]): string {
	const fields = allFields(form);
	const answerNames = fields.filter((f) => f.type !== "heading" && f.type !== "agreement").map((f) => f.name);
	const agreementNames = fields.filter((f) => f.type === "agreement").map((f) => f.name);
	const rows: Cell[][] = [
		["handle", "did", "status", ...answerNames, ...agreementNames.map((n) => `agreement:${n}`), "agreed_at", "updated_at"],
	];
	for (const r of regs) {
		rows.push([
			r.handle,
			r.did,
			r.status,
			...answerNames.map((n) => answerCell(r.answers[n])),
			...agreementNames.map((n) => r.agreements[n] ?? null),
			r.agreedAt,
			r.updatedAt,
		]);
	}
	return toCsv(rows);
}
