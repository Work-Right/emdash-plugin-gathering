/**
 * One field in the form builder.
 *
 * Adapted from @emdash-cms/plugin-forms `src/admin.tsx` (`FieldRow`,
 * `OptionsEditor`), MIT, © the EmDash contributors. Changes for this
 * plugin's field model: `agreement` (a versioned document the guest
 * accepts) and `heading` (display only); no `file`; no regex `pattern`;
 * length and range rules only; a condition may only point at a field
 * earlier in the form.
 */
import { Button, Checkbox, Input, InputArea, Select } from "@cloudflare/kumo";
import { Plus, Trash } from "@phosphor-icons/react";
import * as React from "react";

import type { FieldCondition, FieldOption, FieldType, FormField } from "../forms/types.js";
import { MoveButtons } from "./ui.js";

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

const WITH_OPTIONS = new Set<FieldType>(["select", "radio", "checkbox-group"]);
const WITH_PLACEHOLDER = new Set<FieldType>(["text", "textarea", "email", "tel", "url", "number"]);
const WITH_LENGTH = new Set<FieldType>(["text", "textarea", "email", "tel", "url"]);

const optionalNumber = (v: string): number | undefined => {
	if (v.trim() === "") return undefined;
	const n = Number(v);
	return Number.isFinite(n) ? n : undefined;
};

function OptionsEditor({ options, onChange, fieldLabel }: { options: FieldOption[]; onChange: (o: FieldOption[]) => void; fieldLabel: string }) {
	const update = (i: number, patch: Partial<FieldOption>) =>
		onChange(
			options.map((o, j) => {
				if (j !== i) return o;
				const next = { ...o, ...patch };
				if (patch.label !== undefined && (!o.value || o.value === autoName(o.label))) next.value = autoName(patch.label);
				return next;
			}),
		);
	return (
		<fieldset className="space-y-2">
			<legend className="text-sm font-medium">Options for {fieldLabel || "this field"}</legend>
			{options.map((o, i) => (
				<div key={i} className="flex items-end gap-2">
					<Input label={`Option ${i + 1} label`} value={o.label} onChange={(e) => update(i, { label: e.target.value })} />
					<Input label={`Option ${i + 1} value`} value={o.value} onChange={(e) => update(i, { value: e.target.value })} />
					<Button variant="ghost" shape="square" aria-label={`Remove option ${i + 1}`} onClick={() => onChange(options.filter((_, j) => j !== i))}>
						<Trash aria-hidden="true" />
					</Button>
				</div>
			))}
			<Button variant="outline" size="sm" icon={<Plus aria-hidden="true" />} onClick={() => onChange([...options, { label: "", value: "" }])}>
				Add option
			</Button>
		</fieldset>
	);
}

export function FieldRow({
	field,
	earlier,
	position,
	first,
	last,
	onChange,
	onRemove,
	onMove,
}: {
	field: FormField;
	/** Fields before this one, in form order: the only valid condition controllers. */
	earlier: FormField[];
	position: string;
	first: boolean;
	last: boolean;
	onChange: (patch: Partial<FormField>) => void;
	onRemove: () => void;
	onMove: (direction: "up" | "down") => void;
}) {
	const display = field.label || `field ${position}`;
	const controllers = earlier.filter((f) => f.type !== "heading" && f.name);
	const conditionItems = [{ label: "Always", value: "" }, ...controllers.map((f) => ({ label: `${f.label || f.name} (${f.name})`, value: f.name }))];
	const conditionValid = !field.condition || controllers.some((f) => f.name === field.condition?.field);

	const setLabel = (label: string) => {
		const patch: Partial<FormField> = { label };
		if (!field.name || field.name === autoName(field.label)) patch.name = autoName(label);
		onChange(patch);
	};

	const setType = (type: FieldType) => {
		const patch: Partial<FormField> = { type };
		if (WITH_OPTIONS.has(type) && !field.options?.length) patch.options = [{ label: "", value: "" }];
		if (type === "agreement" && !field.agreement) patch.agreement = { title: field.label, body: "", version: "" };
		if (type === "heading") patch.required = false;
		onChange(patch);
	};

	const setCondition = (patch: Partial<FieldCondition> | null) => {
		if (patch === null) {
			onChange({ condition: undefined });
			return;
		}
		const next: FieldCondition = { field: "", op: "filled", ...field.condition, ...patch };
		if (next.op === "filled" || next.op === "empty") delete next.value;
		onChange({ condition: next });
	};

	return (
		<div className="space-y-3 rounded-lg border p-3" aria-label={`Field ${position}: ${display}`} role="group">
			<div className="flex items-start gap-3">
				<span className="text-kumo-subtle w-8 pt-7 text-center font-mono text-xs">{position}</span>
				<div className="grid flex-1 grid-cols-2 gap-3">
					<Input label="Label" value={field.label} onChange={(e) => setLabel(e.target.value)} />
					<Input label="Name" value={field.name} onChange={(e) => onChange({ name: e.target.value })} description="The answer key in exports." />
					<Select label="Type" hideLabel={false} value={field.type} onValueChange={(v) => v && setType(v as FieldType)} items={BUILDER_FIELD_TYPES} />
					<Select
						label="Width"
						hideLabel={false}
						value={field.width}
						onValueChange={(v) => onChange({ width: v === "half" ? "half" : "full" })}
						items={[
							{ label: "Full", value: "full" },
							{ label: "Half", value: "half" },
						]}
					/>
				</div>
				<div className="flex items-center gap-1 pt-6">
					<MoveButtons name={display} first={first} last={last} onMove={onMove} />
					<Button variant="ghost" shape="square" aria-label={`Remove ${display}`} onClick={onRemove}>
						<Trash aria-hidden="true" />
					</Button>
				</div>
			</div>

			<div className="ms-11 grid grid-cols-2 gap-3">
				{field.type !== "heading" ? <Checkbox label="Required" checked={field.required} onCheckedChange={(c) => onChange({ required: c })} /> : null}
				{WITH_PLACEHOLDER.has(field.type) ? <Input label="Placeholder" value={field.placeholder ?? ""} onChange={(e) => onChange({ placeholder: e.target.value || undefined })} /> : null}
				{field.type !== "hidden" && field.type !== "heading" ? (
					<Input label="Help text" value={field.helpText ?? ""} onChange={(e) => onChange({ helpText: e.target.value || undefined })} />
				) : null}
				{!["checkbox", "checkbox-group", "agreement", "heading"].includes(field.type) ? (
					<Input label="Default value" value={field.defaultValue ?? ""} onChange={(e) => onChange({ defaultValue: e.target.value || undefined })} />
				) : null}
				{WITH_LENGTH.has(field.type) ? (
					<>
						<Input label="Minimum length" type="number" value={String(field.validation?.minLength ?? "")} onChange={(e) => onChange({ validation: { ...field.validation, minLength: optionalNumber(e.target.value) } })} />
						<Input label="Maximum length" type="number" value={String(field.validation?.maxLength ?? "")} onChange={(e) => onChange({ validation: { ...field.validation, maxLength: optionalNumber(e.target.value) } })} />
					</>
				) : null}
				{field.type === "number" ? (
					<>
						<Input label="Minimum" type="number" value={String(field.validation?.min ?? "")} onChange={(e) => onChange({ validation: { ...field.validation, min: optionalNumber(e.target.value) } })} />
						<Input label="Maximum" type="number" value={String(field.validation?.max ?? "")} onChange={(e) => onChange({ validation: { ...field.validation, max: optionalNumber(e.target.value) } })} />
					</>
				) : null}
			</div>

			{field.type === "agreement" ? (
				<fieldset className="ms-11 space-y-2">
					<legend className="text-sm font-medium">Agreement document</legend>
					<Input label="Agreement title" value={field.agreement?.title ?? ""} onChange={(e) => onChange({ agreement: { title: e.target.value, body: field.agreement?.body ?? "", version: field.agreement?.version ?? "" } })} />
					<InputArea label="Agreement text" description="Markdown." rows={6} value={field.agreement?.body ?? ""} onChange={(e) => onChange({ agreement: { title: field.agreement?.title ?? "", body: e.target.value, version: field.agreement?.version ?? "" } })} />
					<Input
						label="Agreement version"
						description="Recorded with each acceptance. Change it when the text changes, and guests are asked to accept again."
						value={field.agreement?.version ?? ""}
						onChange={(e) => onChange({ agreement: { title: field.agreement?.title ?? "", body: field.agreement?.body ?? "", version: e.target.value } })}
					/>
				</fieldset>
			) : null}

			{WITH_OPTIONS.has(field.type) ? (
				<div className="ms-11">
					<OptionsEditor options={field.options ?? []} fieldLabel={field.label} onChange={(options) => onChange({ options })} />
				</div>
			) : null}

			{field.type !== "heading" ? (
				<div className="ms-11 grid grid-cols-3 gap-3">
					<Select
						label="Show when"
						hideLabel={false}
						value={field.condition?.field ?? ""}
						items={conditionValid ? conditionItems : [...conditionItems, { label: `${field.condition!.field} (must come before this field)`, value: field.condition!.field }]}
						onValueChange={(v) => setCondition(v ? { field: v } : null)}
					/>
					{field.condition ? (
						<Select
							label="Condition"
							hideLabel={false}
							value={field.condition.op}
							items={[
								{ label: "is filled in", value: "filled" },
								{ label: "is empty", value: "empty" },
								{ label: "equals", value: "eq" },
								{ label: "does not equal", value: "neq" },
							]}
							onValueChange={(op) => setCondition({ op: (op ?? "filled") as FieldCondition["op"] })}
						/>
					) : null}
					{field.condition && (field.condition.op === "eq" || field.condition.op === "neq") ? (
						<Input label="Value" value={field.condition.value ?? ""} onChange={(e) => setCondition({ value: e.target.value })} />
					) : null}
				</div>
			) : null}
			{!conditionValid ? (
				<p role="alert" className="text-kumo-danger ms-11 text-sm">
					This field depends on “{field.condition?.field}”, which must come before it. Move it up, or change the condition.
				</p>
			) : null}
		</div>
	);
}
