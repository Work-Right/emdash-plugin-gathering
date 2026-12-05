import { z } from "astro/zod";
import { PluginRouteError } from "emdash";

import { FIELD_TYPES, type FormDefinition } from "./types.js";

export const MAX_PAGES = 20;
export const MAX_FIELDS = 200;

const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
const SLUG_RE = /^[a-z0-9-]{1,64}$/;

const optionSchema = z.object({
	label: z.string().trim().min(1).max(200),
	value: z.string().trim().min(1).max(200),
});

const conditionSchema = z.object({
	field: z.string().regex(NAME_RE),
	op: z.enum(["eq", "neq", "filled", "empty"]),
	value: z.string().max(200).optional(),
});

// No `pattern` rule (unlike plugin-forms): organizer-written regexes would
// run on visitor input in the site worker, and no heuristic reliably rules
// out catastrophic backtracking. Strict object: a posted `pattern` is a 400.
const validationSchema = z.strictObject({
	minLength: z.number().int().min(0).max(20_000).optional(),
	maxLength: z.number().int().min(1).max(20_000).optional(),
	min: z.number().finite().optional(),
	max: z.number().finite().optional(),
});

const fieldSchema = z
	.object({
		id: z.string().min(1).max(64),
		type: z.enum(FIELD_TYPES as [string, ...string[]], { message: "Unknown field type." }),
		label: z.string().trim().min(1).max(500),
		name: z.string().regex(NAME_RE, "Field name must be lowercase letters, digits or _, starting with a letter."),
		placeholder: z.string().max(200).optional(),
		helpText: z.string().max(2000).optional(),
		required: z.boolean(),
		validation: validationSchema.optional(),
		options: z.array(optionSchema).max(100).optional(),
		defaultValue: z.string().max(2000).optional(),
		width: z.enum(["full", "half"]),
		condition: conditionSchema.optional(),
		agreement: z
			.object({
				title: z.string().trim().min(1).max(200),
				body: z.string().trim().min(1).max(20_000),
				version: z.string().trim().min(1).max(64),
			})
			.optional(),
	})
	.superRefine((f, ctx) => {
		if (f.type === "select" || f.type === "radio" || f.type === "checkbox-group") {
			const values = (f.options ?? []).map((o) => o.value);
			if (values.length === 0) {
				ctx.addIssue({ code: "custom", message: `"${f.name}" needs at least one option.` });
			} else if (new Set(values).size !== values.length) {
				ctx.addIssue({ code: "custom", message: `"${f.name}" has duplicate option values.` });
			}
		}
		if (f.type === "agreement" && !f.agreement) {
			ctx.addIssue({ code: "custom", message: `"${f.name}" needs an agreement document.` });
		}
	});

const settingsSchema = z.object({
	deadline: z.iso.datetime({ offset: true, message: "Deadline must be an ISO date-time." }).nullable(),
	submitLabel: z.string().trim().min(1).max(60),
	declineLabel: z.string().trim().min(1).max(60),
	confirmationMessage: z.string().trim().max(2000),
	emailField: z.string().regex(NAME_RE).nullable().optional(),
});

export const formDefinitionSchema = z
	.object({
		name: z.string().trim().min(1).max(200),
		slug: z.string().regex(SLUG_RE, "Slug must be lowercase letters, digits or -."),
		pages: z
			.array(z.object({ title: z.string().max(200).optional(), fields: z.array(fieldSchema) }))
			.min(1)
			.max(MAX_PAGES),
		settings: settingsSchema,
	})
	.superRefine((def, ctx) => {
		const fields = def.pages.flatMap((p) => p.fields);
		if (fields.length > MAX_FIELDS) {
			ctx.addIssue({ code: "custom", message: `A form can have at most ${MAX_FIELDS} fields.` });
			return;
		}
		const seen = new Set<string>();
		for (const f of fields) {
			if (f.condition && !seen.has(f.condition.field)) {
				ctx.addIssue({
					code: "custom",
					message: `"${f.name}" has a condition on "${f.condition.field}", which must be a field earlier in the form.`,
				});
			}
			if (seen.has(f.name)) {
				ctx.addIssue({ code: "custom", message: `Duplicate field name "${f.name}".` });
			}
			seen.add(f.name);
		}
		const emailField = def.settings.emailField;
		if (emailField && !fields.some((f) => f.name === emailField && f.type === "email")) {
			ctx.addIssue({
				code: "custom",
				message: `settings.emailField "${emailField}" must name an email field in the form.`,
			});
		}
	});

/** Validate an organizer-supplied definition; throws a 400 with the issues. */
export function parseFormDefinition(input: unknown): FormDefinition {
	const result = formDefinitionSchema.safeParse(input);
	if (!result.success) {
		const issues = result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
		throw PluginRouteError.badRequest(
			`Invalid form definition: ${issues.map((i) => i.message).join(" ")}`,
			{ issues },
		);
	}
	return result.data as FormDefinition;
}
