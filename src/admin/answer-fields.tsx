/**
 * Inputs for one registration's answers, built from the form definition.
 * Used by the organizer's registration editor: agreements and headings are
 * shown read-only (only the guest accepts a waiver).
 */
import { Checkbox, Input, InputArea, Select } from "@cloudflare/kumo";
import * as React from "react";

import type { AnswerValue, Answers, FormDefinition, FormField } from "../forms/types.js";

const INPUT_TYPE: Partial<Record<FormField["type"], string>> = {
	email: "email",
	number: "number",
	tel: "tel",
	url: "url",
	date: "date",
};

/** Answers as the inputs hold them: strings, booleans and string lists. */
export type Draft = Record<string, string | boolean | string[]>;

export function toDraft(form: FormDefinition, answers: Answers): Draft {
	const draft: Draft = {};
	for (const field of form.pages.flatMap((p) => p.fields)) {
		if (field.type === "heading" || field.type === "agreement") continue;
		const v: AnswerValue | undefined = answers[field.name];
		if (field.type === "checkbox") draft[field.name] = v === true;
		else if (field.type === "checkbox-group") draft[field.name] = Array.isArray(v) ? v : [];
		else draft[field.name] = v === null || v === undefined ? "" : String(v);
	}
	return draft;
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
	if (!message) return null;
	return (
		<p id={id} role="alert" className="text-kumo-danger mt-1 text-sm">
			{message}
		</p>
	);
}

export function AnswerFields({
	form,
	draft,
	onChange,
	errors,
	agreements,
}: {
	form: FormDefinition;
	draft: Draft;
	onChange: (name: string, value: string | boolean | string[]) => void;
	errors: Record<string, string>;
	agreements: Record<string, string>;
}) {
	return (
		<div className="space-y-4">
			{form.pages.map((page, pi) => (
				<fieldset key={pi} className="space-y-4">
					{page.title ? <legend className="text-lg font-semibold">{page.title}</legend> : null}
					{page.fields.map((field) => {
						const errorId = `answer-error-${field.name}`;
						const error = errors[field.name];
						const described = error ? { "aria-describedby": errorId, "aria-invalid": true } : {};
						if (field.type === "heading") {
							return (
								<h3 key={field.id} className="font-semibold">
									{field.label}
								</h3>
							);
						}
						if (field.type === "agreement") {
							const accepted = agreements[field.name];
							return (
								<p key={field.id} className="text-sm">
									<strong>{field.label}:</strong>{" "}
									{accepted ? `Accepted version ${accepted}` : "Not accepted"}
									{accepted && field.agreement && accepted !== field.agreement.version ? ` (current is ${field.agreement.version})` : ""}
								</p>
							);
						}
						const value = draft[field.name];
						let control: React.ReactNode;
						if (field.type === "textarea") {
							control = <InputArea label={field.label} value={String(value ?? "")} onChange={(e) => onChange(field.name, e.target.value)} {...described} />;
						} else if (field.type === "select" || field.type === "radio") {
							control = (
								<Select
									label={field.label}
									hideLabel={false}
									value={String(value ?? "")}
									onValueChange={(v) => onChange(field.name, String(v ?? ""))}
									items={[{ label: "—", value: "" }, ...(field.options ?? [])]}
								/>
							);
						} else if (field.type === "checkbox") {
							control = <Checkbox label={field.label} checked={value === true} onCheckedChange={(c) => onChange(field.name, c)} />;
						} else if (field.type === "checkbox-group") {
							const picked = Array.isArray(value) ? value : [];
							control = (
								<fieldset>
									<legend className="text-sm font-medium">{field.label}</legend>
									{(field.options ?? []).map((o) => (
										<Checkbox
											key={o.value}
											label={o.label}
											checked={picked.includes(o.value)}
											onCheckedChange={(c) => onChange(field.name, c ? [...picked, o.value] : picked.filter((x) => x !== o.value))}
										/>
									))}
								</fieldset>
							);
						} else {
							control = (
								<Input
									label={field.label}
									type={INPUT_TYPE[field.type] ?? "text"}
									value={String(value ?? "")}
									onChange={(e) => onChange(field.name, e.target.value)}
									{...described}
								/>
							);
						}
						return (
							<div key={field.id}>
								{control}
								<FieldError id={errorId} message={error} />
							</div>
						);
					})}
				</fieldset>
			))}
		</div>
	);
}
