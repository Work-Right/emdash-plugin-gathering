/**
 * The registration form builder.
 *
 * The editor is adapted from @emdash-cms/plugin-forms `src/admin.tsx`
 * (`FormEditor`), MIT, © the EmDash contributors; see field-row.tsx for
 * the field model changes. Additions here: several pages, the
 * registration settings (deadline, button labels, email field), saving
 * with the revision read (a 409 means someone else saved first), and
 * making a form active as its own, confirmed action.
 */
import { Badge, Button, Input, InputArea, Select } from "@cloudflare/kumo";
import { ArrowLeft, CheckCircle, PencilSimple, Plus, Trash } from "@phosphor-icons/react";
import * as React from "react";

import type { FormDefinition, FormField, FormPage } from "../forms/types.js";
import type { StoredForm } from "../storage.js";
import { ApiError, call, messageOf, ROLE } from "./api.js";
import { autoName, FieldRow } from "./field-row.js";
import { EmptyState, ErrorBanner, formatDateTime, Loading, PageHeader, RequireRole, StatusNote } from "./ui.js";

interface FormsList {
	forms: Array<{ id: string; form: StoredForm }>;
	activeFormId: string | null;
}

const NEW_FORM: FormDefinition = {
	name: "",
	slug: "",
	settings: { deadline: null, submitLabel: "I'm in", declineLabel: "Can't make it", confirmationMessage: "" },
	pages: [{ fields: [] }],
};

const slugify = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);

/** ISO ⇄ the value of a datetime-local input (local time). */
function toLocalInput(iso: string | null): string {
	if (!iso) return "";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fromLocalInput(v: string): string | null {
	if (!v) return null;
	const d = new Date(v);
	return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Only what the definition schema accepts: drop empties and leftovers from earlier types. */
function cleanField(f: FormField): FormField {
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

function toDefinition(d: FormDefinition): FormDefinition {
	return {
		name: d.name,
		slug: d.slug,
		settings: d.settings,
		pages: d.pages.map((p) => ({ ...(p.title ? { title: p.title } : {}), fields: p.fields.map(cleanField) })),
	};
}

function Editor({ id, onDone }: { id: string | null; onDone: (message: string | null) => void }) {
	const [def, setDef] = React.useState<FormDefinition | null>(id ? null : NEW_FORM);
	const [revision, setRevision] = React.useState<string | null>(null);
	const [formId, setFormId] = React.useState<string | null>(id);
	const [error, setError] = React.useState<string | null>(null);
	const [issues, setIssues] = React.useState<string[]>([]);
	const [conflict, setConflict] = React.useState(false);
	const [note, setNote] = React.useState<string | null>(null);
	const [saving, setSaving] = React.useState(false);
	const slugTouched = React.useRef(id !== null);

	const load = React.useCallback(async (which: string) => {
		try {
			const res = await call<{ id: string; form: StoredForm; revision: string }>("forms/get", { id: which });
			const { status: _s, version: _v, createdAt: _c, updatedAt: _u, ...definition } = res.form;
			setDef(definition);
			setRevision(res.revision);
			setConflict(false);
			setError(null);
			setIssues([]);
		} catch (e) {
			setError(messageOf(e, "The form couldn't be loaded."));
		}
	}, []);

	React.useEffect(() => {
		if (id) void load(id);
	}, [id, load]);

	if (!def) return error ? <ErrorBanner message={error} /> : <Loading />;

	const fields = def.pages.flatMap((p) => p.fields);
	const emailFields = fields.filter((f) => f.type === "email");
	/** Every structural edit goes through here, so references stay valid. */
	const change = (fn: (d: FormDefinition) => FormDefinition) => setDef((d) => (d ? reconcile(fn(d)) : d));
	const setPage = (pi: number, patch: (page: FormPage) => FormPage) => change((d) => ({ ...d, pages: d.pages.map((p, i) => (i === pi ? patch(p) : p)) }));
	// Not through `change`: a rename passes through intermediate names (even
	// "") while the organizer types, so references follow the field instead
	// of being reconciled away mid-edit.
	const setField = (pi: number, fi: number, patch: Partial<FormField>) =>
		setDef((d) => {
			if (!d) return d;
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
		});
	const removeField = (pi: number, fi: number) =>
		change((d) => ({ ...d, pages: d.pages.map((p, i) => ({ ...p, fields: p.fields.filter((_, j) => !(i === pi && j === fi)) })) }));
	const moveField = (pi: number, fi: number, dir: "up" | "down") =>
		setPage(pi, (p) => {
			const j = dir === "up" ? fi - 1 : fi + 1;
			if (j < 0 || j >= p.fields.length) return p;
			const next = [...p.fields];
			[next[fi], next[j]] = [next[j]!, next[fi]!];
			return { ...p, fields: next };
		});
	const addField = (pi: number) =>
		setPage(pi, (p) => ({ ...p, fields: [...p.fields, { id: crypto.randomUUID(), type: "text", label: "", name: "", required: false, width: "full" }] }));

	const save = async () => {
		setError(null);
		setIssues([]);
		setNote(null);
		const forward = forwardConditions(def);
		if (forward.length) {
			setError("Fix the field order before saving.");
			setIssues(forward);
			return;
		}
		setSaving(true);
		try {
			const res = await call<{ id: string; revision: string }>("forms/save", { id: formId, revision, definition: toDefinition(def) });
			setFormId(res.id);
			setRevision(res.revision);
			slugTouched.current = true;
			setNote(formId ? "Saved. Guests see the new version right away if this form is active." : "Saved. Make it active from the list when it's ready.");
		} catch (e) {
			if (e instanceof ApiError && e.status === 409 && /changed/i.test(e.message)) {
				setConflict(true);
			} else {
				if (e instanceof ApiError && Array.isArray(e.details?.issues)) {
					// The server's message repeats every issue; the list below shows them.
					setIssues((e.details.issues as Array<{ message?: unknown }>).map((i) => String(i.message ?? "")).filter(Boolean));
					setError("The form wasn't saved. Fix these first:");
				} else {
					setError(messageOf(e, "The form couldn't be saved."));
				}
			}
		} finally {
			setSaving(false);
		}
	};

	let position = 0;
	return (
		<div className="space-y-6">
			<div className="flex items-center gap-3">
				<Button variant="ghost" shape="square" aria-label="Back to forms" onClick={() => onDone(null)}>
					<ArrowLeft aria-hidden="true" />
				</Button>
				<h1 className="text-2xl font-semibold">{formId ? `Edit ${def.name || "form"}` : "New registration form"}</h1>
			</div>

			{conflict ? (
				<div role="alert">
					<ErrorBanner
						message="Someone else saved this form since you opened it. Load their version (your unsaved edits here are discarded), or keep editing and copy your changes over afterwards."
						action={
							<div className="flex gap-2">
								<Button size="sm" onClick={() => formId && void load(formId)}>
									Load their version
								</Button>
								<Button size="sm" variant="outline" onClick={() => setConflict(false)}>
									Keep editing
								</Button>
							</div>
						}
					/>
				</div>
			) : null}
			<ErrorBanner message={error} />
			{issues.length ? (
				<ul className="text-kumo-danger list-disc ps-6 text-sm">
					{issues.map((m, i) => (
						<li key={i}>{m}</li>
					))}
				</ul>
			) : null}
			<StatusNote message={note} />

			<div className="grid grid-cols-2 gap-4">
				<Input
					label="Form name"
					value={def.name}
					onChange={(e) => {
						const name = e.target.value;
						setDef((d) => (d ? { ...d, name, ...(slugTouched.current ? {} : { slug: slugify(name) }) } : d));
					}}
				/>
				<Input
					label="Slug"
					value={def.slug}
					description="Lowercase letters, digits and dashes. Used in the CSV file name."
					onChange={(e) => {
						slugTouched.current = true;
						setDef((d) => (d ? { ...d, slug: e.target.value } : d));
					}}
				/>
			</div>

			<section className="space-y-3" aria-labelledby="form-settings">
				<h2 id="form-settings" className="text-lg font-semibold">
					Settings
				</h2>
				<div className="grid grid-cols-2 gap-4">
					<Input
						label="Registration deadline"
						type="datetime-local"
						description="In your time zone. After it, only people with a late pass can confirm or edit. Leave empty for no deadline."
						value={toLocalInput(def.settings.deadline)}
						onChange={(e) => setDef((d) => (d ? { ...d, settings: { ...d.settings, deadline: fromLocalInput(e.target.value) } } : d))}
					/>
					<Select
						label="Email address field"
						hideLabel={false}
						value={def.settings.emailField ?? ""}
						onValueChange={(v) => setDef((d) => (d ? { ...d, settings: { ...d.settings, emailField: v ? v : null } } : d))}
						items={[{ label: "First email field", value: "" }, ...emailFields.map((f) => ({ label: `${f.label || f.name} (${f.name})`, value: f.name }))]}
					/>
					<Input label="Confirm button" value={def.settings.submitLabel} onChange={(e) => setDef((d) => (d ? { ...d, settings: { ...d.settings, submitLabel: e.target.value } } : d))} />
					<Input label="Decline button" value={def.settings.declineLabel} onChange={(e) => setDef((d) => (d ? { ...d, settings: { ...d.settings, declineLabel: e.target.value } } : d))} />
				</div>
				<InputArea label="Confirmation message" rows={2} value={def.settings.confirmationMessage} onChange={(e) => setDef((d) => (d ? { ...d, settings: { ...d.settings, confirmationMessage: e.target.value } } : d))} />
			</section>

			{def.pages.map((page, pi) => (
				<section key={pi} className="space-y-3" aria-label={`Page ${pi + 1}`}>
					<div className="flex items-end justify-between gap-3">
						<Input label={`Page ${pi + 1} title`} value={page.title ?? ""} onChange={(e) => setPage(pi, (p) => ({ ...p, title: e.target.value || undefined }))} />
						<div className="flex gap-2">
							<Button variant="outline" icon={<Plus aria-hidden="true" />} aria-label={`Add field to page ${pi + 1}`} onClick={() => addField(pi)}>
								Add field
							</Button>
							{def.pages.length > 1 ? (
								<Button
									variant="ghost"
									icon={<Trash aria-hidden="true" />}
									aria-label={`Remove page ${pi + 1}`}
									onClick={() => {
										if (page.fields.length && !window.confirm(`Remove page ${pi + 1} and its ${page.fields.length} fields?`)) return;
										change((d) => ({ ...d, pages: d.pages.filter((_, i) => i !== pi) }));
									}}
								>
									Remove page
								</Button>
							) : null}
						</div>
					</div>
					{page.fields.length === 0 ? (
						<EmptyState title="No fields on this page yet." />
					) : (
						page.fields.map((field, fi) => {
							const earlier = fields.slice(0, position);
							position += 1;
							return (
								<FieldRow
									key={field.id}
									field={field}
									earlier={earlier}
									position={`${pi + 1}.${fi + 1}`}
									first={fi === 0}
									last={fi === page.fields.length - 1}
									onChange={(patch) => setField(pi, fi, patch)}
									onRemove={() => removeField(pi, fi)}
									onMove={(dir) => moveField(pi, fi, dir)}
								/>
							);
						})
					)}
				</section>
			))}
			<Button variant="outline" icon={<Plus aria-hidden="true" />} onClick={() => setDef((d) => (d ? { ...d, pages: [...d.pages, { fields: [] }] } : d))}>
				Add page
			</Button>

			<div className="flex items-center gap-3 border-t pt-4">
				<Button onClick={() => void save()} disabled={saving}>
					{formId ? "Save changes" : "Create form"}
				</Button>
				<Button variant="outline" onClick={() => onDone(null)}>
					Done
				</Button>
			</div>
		</div>
	);
}

function FormBuilder() {
	const [list, setList] = React.useState<FormsList | null>(null);
	const [editing, setEditing] = React.useState<string | null | undefined>(undefined);
	const [error, setError] = React.useState<string | null>(null);
	const [note, setNote] = React.useState<string | null>(null);

	const load = React.useCallback(async () => {
		try {
			setList(await call<FormsList>("forms/list"));
		} catch (e) {
			setError(messageOf(e, "Forms couldn't be loaded."));
			setList({ forms: [], activeFormId: null });
		}
	}, []);

	React.useEffect(() => {
		if (editing === undefined) void load();
	}, [editing, load]);

	const activate = async (id: string, name: string) => {
		const current = list?.forms.find((f) => f.id === list.activeFormId);
		const closes = current ? ` ${current.form.name} will close.` : "";
		if (!window.confirm(`Make ${name} the active registration form? Guests will see it from now on.${closes}`)) return;
		setError(null);
		try {
			await call("forms/activate", { id });
			setNote(`${name} is now the active form.`);
			await load();
		} catch (e) {
			setError(messageOf(e, "Couldn't make that form active."));
		}
	};

	if (editing !== undefined) return <Editor id={editing} onDone={(m) => { setNote(m); setEditing(undefined); }} />;
	if (!list) return <Loading />;

	return (
		<div className="space-y-6">
			<PageHeader
				title="Registration form"
				description="One form is active at a time. Saving an active form changes it for guests immediately."
				actions={
					<Button icon={<Plus aria-hidden="true" />} onClick={() => setEditing(null)}>
						New form
					</Button>
				}
			/>
			<ErrorBanner message={error} />
			<StatusNote message={note} />
			{list.forms.length === 0 ? (
				<EmptyState title="No forms yet." description="Create one, then make it active to open registration." />
			) : (
				<div className="overflow-x-auto rounded-lg border">
					<table className="w-full text-sm">
						<caption className="sr-only">Registration forms</caption>
						<thead>
							<tr className="border-b">
								<th className="p-3 text-start font-medium">Name</th>
								<th className="p-3 text-start font-medium">Status</th>
								<th className="p-3 text-start font-medium">Version</th>
								<th className="p-3 text-start font-medium">Updated</th>
								<th className="p-3 text-end font-medium">
									<span className="sr-only">Actions</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{list.forms.map(({ id, form }) => {
								const active = id === list.activeFormId;
								return (
									<tr key={id} className="border-b">
										<td className="p-3">
											<div className="font-medium">{form.name}</div>
											<div className="text-kumo-subtle font-mono text-xs">{form.slug}</div>
										</td>
										<td className="p-3">
											<Badge variant={active ? "success" : "secondary"}>{active ? "Active" : form.status === "closed" ? "Closed" : "Draft"}</Badge>
										</td>
										<td className="p-3">{form.version}</td>
										<td className="p-3">{formatDateTime(form.updatedAt)}</td>
										<td className="p-3">
											<div className="flex justify-end gap-1">
												{!active ? (
													<Button variant="outline" size="sm" icon={<CheckCircle aria-hidden="true" />} aria-label={`Make ${form.name} active`} onClick={() => void activate(id, form.name)}>
														Make active
													</Button>
												) : null}
												<Button variant="ghost" shape="square" aria-label={`Edit ${form.name}`} onClick={() => setEditing(id)}>
													<PencilSimple aria-hidden="true" />
												</Button>
											</div>
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}

export function FormBuilderPage() {
	return (
		<RequireRole min={ROLE.ADMIN} what="build the registration form">
			<FormBuilder />
		</RequireRole>
	);
}
