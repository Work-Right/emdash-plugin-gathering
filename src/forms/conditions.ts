import type { Answers, FormDefinition, FormField } from "./types.js";

function filled(value: unknown): boolean {
	return !(
		value === null ||
		value === undefined ||
		value === "" ||
		value === false ||
		(Array.isArray(value) && value.length === 0)
	);
}

/** Whether `field` shows, given answers to the fields before it. */
export function isFieldVisible(field: FormField, answers: Answers): boolean {
	const c = field.condition;
	if (!c) return true;
	const v = answers[c.field];
	const target = c.value ?? "";
	switch (c.op) {
		case "filled":
			return filled(v);
		case "empty":
			return !filled(v);
		case "eq":
			return Array.isArray(v) ? v.includes(target) : String(v ?? "") === target;
		case "neq":
			return Array.isArray(v) ? !v.includes(target) : String(v ?? "") !== target;
	}
}

export function allFields(form: FormDefinition): FormField[] {
	return form.pages.flatMap((p) => p.fields);
}

/**
 * Fields visible for these answers, in form order. A hidden field's answer
 * is treated as absent, so a hidden controller also hides its dependants
 * (conditions only reference earlier fields; the schema enforces that).
 */
export function visibleFields(form: FormDefinition, answers: Answers): FormField[] {
	const visible: FormField[] = [];
	const seen: Answers = {};
	for (const field of allFields(form)) {
		if (!isFieldVisible(field, seen)) continue;
		visible.push(field);
		seen[field.name] = answers[field.name] ?? null;
	}
	return visible;
}
