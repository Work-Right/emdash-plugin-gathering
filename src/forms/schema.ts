import * as v from "valibot";

import { GatheringError } from "../errors.js";
import { integer, isoDateTime, object, strictObject, text, trimmed } from "../validation.js";
import { FIELD_TYPES, type FormDefinition } from "./types.js";

export const MAX_PAGES = 20;
export const MAX_FIELDS = 200;

const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
const SLUG_RE = /^[a-z0-9-]{1,64}$/;

const maxText = (max: number) => v.pipe(v.string(), v.maxLength(max));

const optionSchema = object({ label: trimmed(1, 200), value: trimmed(1, 200) });

const conditionSchema = object({
	field: v.pipe(v.string(), v.regex(NAME_RE)),
	op: v.picklist(["eq", "neq", "filled", "empty"]),
	value: v.optional(maxText(200)),
});

// No `pattern` rule (unlike plugin-forms): organizer-written regexes would
// run on visitor input in the site worker, and no heuristic reliably rules
// out catastrophic backtracking. Strict object: a posted `pattern` is a 400.
const validationSchema = strictObject({
	minLength: v.optional(v.pipe(integer, v.minValue(0), v.maxValue(20_000))),
	maxLength: v.optional(v.pipe(integer, v.minValue(1), v.maxValue(20_000))),
	min: v.optional(v.pipe(v.number(), v.finite())),
	max: v.optional(v.pipe(v.number(), v.finite())),
});

const fieldSchema = v.pipe(
	object({
		id: text(1, 64),
		type: v.picklist(FIELD_TYPES, "Unknown field type."),
		label: trimmed(1, 500),
		name: v.pipe(
			v.string(),
			v.regex(NAME_RE, "Field name must be lowercase letters, digits or _, starting with a letter."),
		),
		placeholder: v.optional(maxText(200)),
		helpText: v.optional(maxText(2000)),
		required: v.boolean(),
		validation: v.optional(validationSchema),
		options: v.optional(v.pipe(v.array(optionSchema), v.maxLength(100))),
		defaultValue: v.optional(maxText(2000)),
		width: v.picklist(["full", "half"]),
		condition: v.optional(conditionSchema),
		agreement: v.optional(object({ title: trimmed(1, 200), body: trimmed(1, 20_000), version: trimmed(1, 64) })),
	}),
	v.rawCheck(({ dataset, addIssue }) => {
		if (!dataset.typed) return;
		const f = dataset.value;
		if (f.type === "select" || f.type === "radio" || f.type === "checkbox-group") {
			const values = (f.options ?? []).map((o) => o.value);
			if (values.length === 0) {
				addIssue({ message: `"${f.name}" needs at least one option.` });
			} else if (new Set(values).size !== values.length) {
				addIssue({ message: `"${f.name}" has duplicate option values.` });
			}
		}
		if (f.type === "agreement" && !f.agreement) {
			addIssue({ message: `"${f.name}" needs an agreement document.` });
		}
	}),
);

const settingsSchema = object({
	deadline: v.nullable(isoDateTime("Deadline must be an ISO date-time.")),
	submitLabel: trimmed(1, 60),
	declineLabel: trimmed(1, 60),
	confirmationMessage: trimmed(0, 2000),
	emailField: v.optional(v.nullable(v.pipe(v.string(), v.regex(NAME_RE)))),
});

export const formDefinitionSchema = v.pipe(
	object({
		name: trimmed(1, 200),
		slug: v.pipe(v.string(), v.regex(SLUG_RE, "Slug must be lowercase letters, digits or -.")),
		pages: v.pipe(
			v.array(object({ title: v.optional(maxText(200)), fields: v.array(fieldSchema) })),
			v.minLength(1),
			v.maxLength(MAX_PAGES),
		),
		settings: settingsSchema,
	}),
	v.rawCheck(({ dataset, addIssue }) => {
		if (!dataset.typed) return;
		const def = dataset.value;
		const fields = def.pages.flatMap((p) => p.fields);
		if (fields.length > MAX_FIELDS) {
			addIssue({ message: `A form can have at most ${MAX_FIELDS} fields.` });
			return;
		}
		const seen = new Set<string>();
		for (const f of fields) {
			if (f.condition && !seen.has(f.condition.field)) {
				addIssue({
					message: `"${f.name}" has a condition on "${f.condition.field}", which must be a field earlier in the form.`,
				});
			}
			if (seen.has(f.name)) {
				addIssue({ message: `Duplicate field name "${f.name}".` });
			}
			seen.add(f.name);
		}
		const emailField = def.settings.emailField;
		if (emailField && !fields.some((f) => f.name === emailField && f.type === "email")) {
			addIssue({ message: `settings.emailField "${emailField}" must name an email field in the form.` });
		}
	}),
);

/** Validate an organizer-supplied definition; throws a 400 with the issues. */
export function parseFormDefinition(input: unknown): FormDefinition {
	const result = v.safeParse(formDefinitionSchema, input);
	if (!result.success) {
		const issues = result.issues.map((i) => ({ path: v.getDotPath(i) ?? "", message: i.message }));
		throw GatheringError.badRequest(`Invalid form definition: ${issues.map((i) => i.message).join(" ")}`, { issues });
	}
	return result.output as FormDefinition;
}
