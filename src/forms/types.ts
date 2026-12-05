/**
 * Registration form definitions. The field model follows
 * `@emdash-cms/plugin-forms` (MIT, src/types.ts) so definitions and the
 * admin builder stay familiar to EmDash users. Differences:
 * - `agreement`: a versioned document the registrant must accept
 *   (waiver, code of conduct).
 * - `heading`: display-only, no answer.
 * - `file` is not supported; registrations take no uploads.
 * - no `validation.pattern`: organizer regexes would run on visitor input
 *   (ReDoS), so only type, length and range rules exist.
 */

export type FieldType =
	| "text"
	| "email"
	| "textarea"
	| "number"
	| "tel"
	| "url"
	| "date"
	| "select"
	| "radio"
	| "checkbox"
	| "checkbox-group"
	| "hidden"
	| "agreement"
	| "heading";

export const FIELD_TYPES: readonly FieldType[] = [
	"text",
	"email",
	"textarea",
	"number",
	"tel",
	"url",
	"date",
	"select",
	"radio",
	"checkbox",
	"checkbox-group",
	"hidden",
	"agreement",
	"heading",
];

export interface FieldOption {
	label: string;
	value: string;
}

export interface FieldCondition {
	/** `name` of a field earlier in the form. */
	field: string;
	op: "eq" | "neq" | "filled" | "empty";
	value?: string;
}

export interface FieldValidation {
	minLength?: number;
	maxLength?: number;
	min?: number;
	max?: number;
}

export interface AgreementDoc {
	title: string;
	/** Markdown. */
	body: string;
	/** Recorded with each acceptance; bump it when the text changes. */
	version: string;
}

export interface FormField {
	id: string;
	type: FieldType;
	label: string;
	/** Answer key, unique across the form. */
	name: string;
	placeholder?: string;
	helpText?: string;
	required: boolean;
	validation?: FieldValidation;
	options?: FieldOption[];
	defaultValue?: string;
	width: "full" | "half";
	condition?: FieldCondition;
	agreement?: AgreementDoc;
}

export interface FormPage {
	title?: string;
	fields: FormField[];
}

export interface FormSettings {
	/** ISO timestamp after which confirmations close (late passes excepted). */
	deadline: string | null;
	submitLabel: string;
	declineLabel: string;
	confirmationMessage: string;
	/**
	 * `name` of the `email` field that holds the registrant's address, used
	 * for email broadcasts. Unset: the first `email` field in the form.
	 */
	emailField?: string | null;
}

export interface FormDefinition {
	name: string;
	slug: string;
	pages: FormPage[];
	settings: FormSettings;
}

export type AnswerValue = string | number | boolean | string[] | null;
export type Answers = Record<string, AnswerValue>;

/** Field types that carry no answer. */
export function isDisplayOnly(type: FieldType): boolean {
	return type === "heading";
}
