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
 * Fields visible for these answers, in form order. A field whose controller
 * is hidden is hidden too, whatever its op: otherwise `neq` and `empty`
 * would read the hidden controller's absent answer as a match. Conditions
 * only reference earlier fields (the schema enforces that), so one pass
 * settles chains.
 */
export function visibleFields(form: FormDefinition, answers: Answers): FormField[] {
	const visible: FormField[] = [];
	const shown = new Set<string>();
	for (const field of allFields(form)) {
		if (field.condition && !shown.has(field.condition.field)) continue;
		if (!isFieldVisible(field, answers)) continue;
		visible.push(field);
		shown.add(field.name);
	}
	return visible;
}
