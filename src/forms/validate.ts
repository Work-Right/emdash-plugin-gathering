import { visibleFields } from "./conditions.js";
import type { AnswerValue, Answers, FormDefinition, FormField } from "./types.js";

export const SHORT_MAX = 320;
export const LONG_MAX = 2000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ValidationResult {
	answers: Answers;
	/** Agreement field name → accepted document version. */
	agreements: Record<string, string>;
	/** Field name → message. Empty when valid. */
	errors: Record<string, string>;
}

function truthy(v: unknown): boolean {
	return v === true || v === "on" || v === "true" || v === "1";
}

function str(v: unknown, max: number): string | null {
	if (typeof v !== "string" && typeof v !== "number") return null;
	const s = String(v).trim().slice(0, max);
	return s === "" ? null : s;
}

function coerce(field: FormField, raw: unknown): { value: AnswerValue; error?: string } {
	switch (field.type) {
		case "textarea":
			return { value: str(raw, LONG_MAX) };
		case "number": {
			const s = str(raw, 64);
			if (s === null) return { value: null };
			const n = Number(s);
			return Number.isFinite(n) ? { value: n } : { value: null, error: "Enter a number." };
		}
		case "checkbox":
		case "agreement":
			return { value: truthy(raw) };
		case "checkbox-group": {
			const allowed = new Set((field.options ?? []).map((o) => o.value));
			const list = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
			const picked = [...new Set(list.filter((x): x is string => typeof x === "string" && allowed.has(x)))];
			return { value: picked };
		}
		default:
			return { value: str(raw, SHORT_MAX) };
	}
}

function isEmpty(v: AnswerValue): boolean {
	return v === null || v === false || v === "" || (Array.isArray(v) && v.length === 0);
}

function check(field: FormField, value: AnswerValue, skipRequired = false): string | null {
	if (isEmpty(value)) {
		if (!field.required || skipRequired) return null;
		return field.type === "agreement" ? "Please read and accept this." : "Required.";
	}
	const v = field.validation;
	if (typeof value === "string") {
		if (field.type === "email" && !EMAIL_RE.test(value)) return "Enter a valid email.";
		if (field.type === "url") {
			const ok = URL.canParse(value) && ["https:", "http:"].includes(new URL(value).protocol);
			if (!ok) return "Enter a web address starting with https://.";
		}
		if (field.type === "date" && (!DATE_RE.test(value) || Number.isNaN(Date.parse(value)))) {
			return "Enter a date as YYYY-MM-DD.";
		}
		if ((field.type === "select" || field.type === "radio") && !(field.options ?? []).some((o) => o.value === value)) {
			return "Choose one of the listed options.";
		}
		if (v?.minLength !== undefined && value.length < v.minLength) return `Use at least ${v.minLength} characters.`;
		if (v?.maxLength !== undefined && value.length > v.maxLength) return `Use at most ${v.maxLength} characters.`;
	}
	if (typeof value === "number") {
		if (v?.min !== undefined && value < v.min) return `Use a number of at least ${v.min}.`;
		if (v?.max !== undefined && value > v.max) return `Use a number no more than ${v.max}.`;
	}
	return null;
}

/**
 * Coerce and validate posted answers against a definition. Only visible
 * fields are validated or kept; unknown keys are dropped. Accepted
 * agreements are returned separately with the document version accepted.
 * `skipAgreements` (organizer edits) neither requires nor records them.
 * `skipRequired` (declined registrations, whose guests never filled the
 * form in) lets required fields be empty; type and format checks still run.
 */
export function validateAnswers(
	form: FormDefinition,
	raw: Record<string, unknown>,
	opts: { skipAgreements?: boolean; skipRequired?: boolean } = {},
): ValidationResult {
	const coerced: Answers = {};
	const errors: Record<string, string> = {};
	for (const field of form.pages.flatMap((p) => p.fields)) {
		if (field.type === "heading") continue;
		const { value, error } = coerce(field, raw[field.name]);
		coerced[field.name] = value;
		if (error) errors[field.name] = error;
	}

	const answers: Answers = {};
	const agreements: Record<string, string> = {};
	const visible = new Set(visibleFields(form, coerced).map((f) => f.name));
	for (const field of form.pages.flatMap((p) => p.fields)) {
		if (field.type === "heading" || !visible.has(field.name)) {
			delete errors[field.name];
			continue;
		}
		const value = coerced[field.name] ?? null;
		if (field.type === "agreement") {
			if (opts.skipAgreements) continue;
			const message = check(field, value);
			if (message) errors[field.name] = message;
			else if (value === true && field.agreement) agreements[field.name] = field.agreement.version;
			continue;
		}
		if (!errors[field.name]) {
			const message = check(field, value, opts.skipRequired);
			if (message) errors[field.name] = message;
		}
		answers[field.name] = value;
	}
	return { answers, agreements, errors };
}
