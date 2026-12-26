/**
 * Editing a form definition, shared by the npm plugin's React form builder and
 * the sandboxed build's Block Kit one. Pure: no storage and no UI.
 */
import type { FieldType, FormDefinition, FormField } from "./types.js";

export const BUILDER_FIELD_TYPES: Array<{ value: FieldType; label: string }> = [
	{ value: "text", label: "Short text" },
	{ value: "textarea", label: "Long text" },
	{ value: "email", label: "Email" },
	{ value: "tel", label: "Phone" },
	{ value: "url", label: "Web address" },
	{ value: "number", label: "Number" },
	{ value: "date", label: "Date" },
	{ value: "select", label: "Dropdown" },
	{ value: "radio", label: "Choose one" },
	{ value: "checkbox", label: "Checkbox" },
	{ value: "checkbox-group", label: "Choose several" },
	{ value: "hidden", label: "Hidden value" },
	{ value: "agreement", label: "Agreement (waiver, code of conduct)" },
	{ value: "heading", label: "Heading (display only)" },
];

const NON_ALNUM = /[^a-z0-9]+/g;
const EDGE_UNDERSCORES = /^_+|_+$/g;

/** Label → answer key: lowercase letters, digits and `_`, starting with a letter. */
export function autoName(label: string): string {
	const base = label.toLowerCase().replace(NON_ALNUM, "_").replace(EDGE_UNDERSCORES, "").slice(0, 63);
	if (!base) return "";
	return /^[a-z]/.test(base) ? base : `f_${base}`.slice(0, 64);
}

export const WITH_OPTIONS = new Set<FieldType>(["select", "radio", "checkbox-group"]);
export const WITH_PLACEHOLDER = new Set<FieldType>(["text", "textarea", "email", "tel", "url", "number"]);
export const WITH_LENGTH = new Set<FieldType>(["text", "textarea", "email", "tel", "url"]);

export const NEW_FORM: FormDefinition = {
	name: "",
	slug: "",
	settings: { deadline: null, submitLabel: "I'm in", declineLabel: "Can't make it", confirmationMessage: "" },
	pages: [{ fields: [] }],
};

/** Form name → slug. */
export const slugify = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);

/** Only what the definition schema accepts: drop empties and leftovers from earlier types. */
export function cleanField(f: FormField): FormField {
	const out: FormField = { id: f.id, type: f.type, label: f.label, name: f.name, required: f.type === "heading" ? false : f.required, width: f.width };
	if (f.placeholder) out.placeholder = f.placeholder;
	if (f.helpText) out.helpText = f.helpText;
	if (f.defaultValue) out.defaultValue = f.defaultValue;
	const v = Object.fromEntries(Object.entries(f.validation ?? {}).filter(([, n]) => n !== undefined));
	if (Object.keys(v).length) out.validation = v;
	if (["select", "radio", "checkbox-group"].includes(f.type)) out.options = f.options ?? [];
	if (f.type === "agreement" && f.agreement) out.agreement = f.agreement;
	if (f.condition && f.type !== "heading") out.condition = f.condition;
	return out;
}

/**
 * Keep references valid after structural edits: the email-field setting
 * must name an existing email field, and a condition must name a field
 * that still exists. (A condition pointing at a *later* field is left for
 * the organizer to fix: see `forwardConditions`.)
 */
export function reconcile(d: FormDefinition): FormDefinition {
	const fields = d.pages.flatMap((p) => p.fields);
	const names = new Set(fields.filter((f) => f.type !== "heading").map((f) => f.name));
	const emailField = d.settings.emailField && fields.some((f) => f.type === "email" && f.name === d.settings.emailField) ? d.settings.emailField : null;
	return {
		...d,
		settings: { ...d.settings, emailField },
		pages: d.pages.map((p) => ({ ...p, fields: p.fields.map((f) => (f.condition && !names.has(f.condition.field) ? { ...f, condition: undefined } : f)) })),
	};
}

/** Messages for conditions whose controller comes after the field (the server rejects those). */
export function forwardConditions(d: FormDefinition): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const f of d.pages.flatMap((p) => p.fields)) {
		if (f.condition && !seen.has(f.condition.field)) {
			out.push(`${f.label || f.name} depends on “${f.condition.field}”, which comes after it. Move it up, or change the condition.`);
		}
		seen.add(f.name);
	}
	return out;
}

/** Change one field. Conditions and the email-field setting follow a renamed field. */
export function updateField(d: FormDefinition, pi: number, fi: number, patch: Partial<FormField>): FormDefinition {
	const before = d.pages[pi]!.fields[fi]!;
	const renamed = patch.name !== undefined && patch.name !== before.name ? { from: before.name, to: patch.name } : null;
	let emailField = d.settings.emailField ?? null;
	// A renamed email field keeps being the email field; one that stops being an email field isn't.
	if (renamed && emailField === renamed.from) emailField = renamed.to;
	if (patch.type && patch.type !== "email" && before.type === "email" && emailField === (renamed?.to ?? before.name)) emailField = null;
	return {
		...d,
		settings: { ...d.settings, emailField },
		pages: d.pages.map((p, i) => ({
			...p,
			fields: p.fields.map((f, j) => {
				const next = i === pi && j === fi ? { ...f, ...patch } : f;
				// Keep dependants pointing at a renamed controller.
				return renamed && next.condition?.field === renamed.from ? { ...next, condition: { ...next.condition, field: renamed.to } } : next;
			}),
		})),
	};
}
