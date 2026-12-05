import type { FormDefinition } from "../forms/types.js";
import type { Registration } from "../storage.js";

// Deliberately loose and linear: one @, no whitespace, a dot in the domain.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmail(value: string): boolean {
	return EMAIL_RE.test(value);
}

/**
 * The answer that holds a registrant's email address: the field named by
 * `settings.emailField`, else the first `email`-type field in the form.
 */
export function findEmailField(form: FormDefinition): string | null {
	const fields = form.pages.flatMap((p) => p.fields);
	const named = form.settings.emailField;
	if (named && fields.some((f) => f.name === named && f.type === "email")) return named;
	return fields.find((f) => f.type === "email")?.name ?? null;
}

/** The registrant's usable email address, or null. */
export function emailOf(form: FormDefinition, registration: Registration): string | null {
	const field = findEmailField(form);
	const value = field ? registration.answers[field] : null;
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return isEmail(trimmed) ? trimmed : null;
}
