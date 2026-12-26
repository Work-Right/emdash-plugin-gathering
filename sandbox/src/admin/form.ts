import * as v from "valibot";

import { GatheringError } from "../../../src/errors.js";
import { allFields } from "../../../src/forms/conditions.js";
import {
	autoName,
	BUILDER_FIELD_TYPES,
	cleanField,
	forwardConditions,
	NEW_FORM,
	reconcile,
	slugify,
	updateField,
	WITH_LENGTH,
	WITH_OPTIONS,
	WITH_PLACEHOLDER,
} from "../../../src/forms/edit.js";
import { MAX_PAGES, parseFormDefinition } from "../../../src/forms/schema.js";
import { activateForm, getActiveForm, getForm, saveForm } from "../../../src/forms/store.js";
import { FIELD_TYPES, type FieldCondition, type FieldOption, type FieldType, type FormDefinition, type FormField as Question } from "../../../src/forms/types.js";
import type { StoredForm } from "../../../src/storage.js";
import { integer, object } from "../../../src/validation.js";
import { actions, banner, type Block, button, confirm, type FormField, header, note, numberField, type Option, selectField, textField, toggleField } from "./blocks.js";
import { ADMIN, type Admin, go, type Page, pager, ROWS, str, type Values, type View } from "./page.js";

const text = v.optional(v.string());
const state = object({
	view: v.picklist(["list", "edit", "settings", "pages", "add", "question"]),
	cursor: text,
	/** The open form, and the revision on screen: a save against an older one is refused. */
	id: text,
	rev: text,
	/** First question listed. */
	from: v.optional(integer),
	/** The question being edited, or none for a new one. */
	field: text,
	page: v.optional(integer),
	type: v.optional(v.picklist(FIELD_TYPES)),
});
type State = v.InferOutput<typeof state>;
type Open = { id: string; form: StoredForm; revision: string };

const START: State = { view: "list" };
const typeLabel = (type: FieldType) => BUILDER_FIELD_TYPES.find((t) => t.value === type)!.label;
const STATUS = { draft: "Draft", active: "Active", closed: "Closed" } as const;
const CHANGED = "Someone else changed this form since you opened it, so your change wasn't saved. What you typed is still here to copy. Load the latest version, then make your change again.";

const MOVED_ON = "Someone else changed this form since you opened it, so nothing was moved. This is the latest version.";

async function open(admin: Admin, s: State): Promise<Open> {
	const found = s.id ? await getForm(admin.storage.forms, s.id) : null;
	if (!found) throw GatheringError.notFound("Form not found.");
	return found;
}

/** Change the form and save it, against the revision the organizer was looking at. */
async function change(admin: Admin, s: State, edit: (def: FormDefinition) => FormDefinition): Promise<State> {
	const { id, form, revision } = await open(admin, s);
	if (revision !== s.rev) throw GatheringError.conflict(s.view === "edit" ? MOVED_ON : CHANGED);
	const { status: _s, version: _v, createdAt: _c, updatedAt: _u, ...def } = form;
	const next = reconcile(edit(def));
	const misplaced = forwardConditions(next);
	if (misplaced.length) throw GatheringError.badRequest(misplaced.join(" "));
	const saved = await saveForm(admin.storage.forms, id, parseFormDefinition(next), admin.now, revision);
	return { view: "edit", id, rev: saved.revision, ...(s.from ? { from: s.from } : {}) };
}

const savedNote = (what: string) => `${what} If this form is active, guests see it right away.`;

/** Page and position of a question, by its id. */
function find(def: FormDefinition, fieldId: string | undefined) {
	for (const [pi, page] of def.pages.entries()) {
		const fi = page.fields.findIndex((f) => f.id === fieldId);
		if (fi >= 0) return { pi, fi, field: page.fields[fi]! };
	}
	throw GatheringError.notFound("That question is gone. Someone may have removed it.");
}

const back = (view: View<State>, label = "Back to the form") => {
	const { id, rev, from } = view.state;
	return go(view, label, { view: "edit", ...(id ? { id } : {}), ...(rev ? { rev } : {}), ...(from ? { from } : {}) });
};

/** Shown above a form that was filled in against an older version. */
const stale = (view: View<State>, found: Open): Block[] =>
	found.revision === view.state.rev ? [] : [banner("This form has changed since you opened it.", undefined, "alert"), actions(go(view, "Load the latest version", { ...view.state, rev: found.revision }))];

// ── Forms ──

async function forms(admin: Admin, view: View<State>): Promise<Block[]> {
	const { cursor } = view.state;
	const page = await admin.storage.forms.query({ orderBy: { updatedAt: "desc" }, limit: ROWS, ...(cursor ? { cursor } : {}) });
	const active = await getActiveForm(admin.storage.forms, admin.kv);
	return [
		header("Registration form"),
		note("Guests register with the active form. Only one form is active at a time."),
		{
			type: "table",
			page_action_id: "go",
			empty_text: "No forms yet. Name one below to start.",
			columns: [
				{ key: "name", label: "Form" },
				{ key: "status", label: "Status", format: "badge" },
				{ key: "updated", label: "Updated", format: "relative_time" },
				{ key: "edit", label: "", format: "element" },
				{ key: "activate", label: "", format: "element" },
			],
			rows: page.items.map(({ id, data }) => ({
				name: data.name,
				status: STATUS[data.status],
				updated: data.updatedAt,
				edit: button("open", "Edit", view.value(id)),
				...(id === active?.id
					? {}
					: {
							activate: button(
								"activate",
								"Make active",
								view.value(id),
								confirm("Make this form active?", `Guests will register with ${data.name}.${active ? ` ${active.form.name} will close.` : ""}`, "Make active", false),
							),
						}),
			})),
		},
		...pager(view, page),
		{ type: "form", block_id: view.formId("create"), fields: [textField("name", "New form's name")], submit: { label: "Create form", action_id: "create" } },
	];
}

// ── One form ──

async function overview(admin: Admin, view: View<State>): Promise<Block[]> {
	const found = await open(admin, view.state);
	const { form } = found;
	// Nothing is typed here, so always act on the latest version.
	const s: State = { ...view.state, rev: found.revision };
	const here: View<State> = { ...view, state: s, value: (arg, to = s) => view.value(arg, to) };
	const all = form.pages.flatMap((page, pi) => page.fields.map((field, fi) => ({ field, pi, number: `${pi + 1}.${fi + 1}` })));
	const from = Math.max(0, Math.min(s.from ?? 0, Math.floor(Math.max(all.length - 1, 0) / ROWS) * ROWS));
	const shown = all.slice(from, from + ROWS);
	const turn = (label: string, to: number) => go(here, label, { ...s, from: to });
	const at = deadlineParts(form.settings.deadline);
	const empty = form.pages.flatMap((p, i) => (p.fields.length ? [] : [i + 1]));
	return [
		actions(go(here, "Back to forms", START)),
		header(form.name),
		note(
			[
				STATUS[form.status],
				form.settings.deadline ? `closes ${at.date ? `${at.date} ${at.time} (UTC${at.offset})` : form.settings.deadline}` : "no deadline",
				form.pages.length > 1 ? `${form.pages.length} pages${empty.length ? ` (no questions on page ${empty.join(", ")})` : ""}` : null,
				all.length > ROWS ? `questions ${from + 1} to ${from + shown.length} of ${all.length}` : null,
			]
				.filter(Boolean)
				.join(" · "),
		),
		actions(
			go(here, "Add question", { ...s, view: "add" }, "primary"),
			go(here, "Form settings", { ...s, view: "settings" }),
			go(here, "Form pages", { ...s, view: "pages" }),
		),
		{
			type: "table",
			page_action_id: "go",
			empty_text: "No questions yet.",
			columns: [
				{ key: "number", label: "No." },
				{ key: "label", label: "Question" },
				{ key: "type", label: "Type" },
				{ key: "when", label: "Asked" },
				{ key: "edit", label: "", format: "element" },
				{ key: "move", label: "", format: "element" },
			],
			rows: shown.map(({ field, pi, number }, i) => {
				const moves: Option[] = [];
				if (from + i > 0 || pi > 0) moves.push({ label: "Up", value: here.value(`up:${field.id}`) });
				if (from + i < all.length - 1 || pi < form.pages.length - 1) moves.push({ label: "Down", value: here.value(`down:${field.id}`) });
				return {
					number,
					label: field.label,
					type: typeLabel(field.type),
					when: field.type === "heading" ? "" : `${field.required ? "Required" : "Optional"}${field.condition ? ", sometimes" : ""}`,
					edit: go(here, "Edit", { ...s, view: "question", field: field.id }),
					...(moves.length ? { move: { type: "menu", action_id: "move", label: "Move", items: moves } } : {}),
				};
			}),
		},
		...(all.length > ROWS ? [actions(...(from > 0 ? [turn("Previous questions", from - ROWS)] : []), ...(from + ROWS < all.length ? [turn("More questions", from + ROWS)] : []))] : []),
	];
}

function move(def: FormDefinition, fieldId: string, direction: string): FormDefinition {
	const { pi, fi, field } = find(def, fieldId);
	const pages = def.pages.map((p) => ({ ...p, fields: [...p.fields] }));
	const from = pages[pi]!.fields;
	const to = direction === "up" ? fi - 1 : fi + 1;
	from.splice(fi, 1);
	// Past either end of its page, a question goes to the page next door.
	if (to >= 0 && to <= from.length) from.splice(to, 0, field);
	else if (to < 0 && pi > 0) pages[pi - 1]!.fields.push(field);
	else if (to > 0 && pi < pages.length - 1) pages[pi + 1]!.fields.unshift(field);
	else from.splice(fi, 0, field);
	return { ...def, pages };
}

// ── Settings ──

const DEADLINE_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
/** Every UTC offset in use. The server can't tell the organizer's time zone. */
const OFFSETS =
	"-12:00 -11:00 -10:00 -09:30 -09:00 -08:00 -07:00 -06:00 -05:00 -04:00 -03:30 -03:00 -02:30 -02:00 -01:00 +00:00 +01:00 +02:00 +03:00 +03:30 +04:00 +04:30 +05:00 +05:30 +05:45 +06:00 +06:30 +07:00 +08:00 +08:45 +09:00 +09:30 +10:00 +10:30 +11:00 +12:00 +12:45 +13:00 +13:45 +14:00".split(
		" ",
	);

function deadlineParts(iso: string | null) {
	const m = DEADLINE_RE.exec(iso ?? "");
	return m ? { date: m[1]!, time: m[2]!, offset: m[3] === "Z" ? "+00:00" : m[3]! } : { date: "", time: "23:59", offset: "+00:00" };
}

function readDeadline(values: Values, before: string | null): string | null {
	const date = str(values, "date");
	if (!date) return null;
	const time = str(values, "time").padStart(5, "0");
	if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw GatheringError.badRequest("Deadline time: use 24-hour time, such as 23:59.");
	const offset = str(values, "offset");
	const old = deadlineParts(before);
	// Unchanged: keep it exactly, seconds included.
	if (before && old.date === date && old.time === time && old.offset === offset) return before;
	return `${date}T${time}:00${offset}`;
}

async function settings(admin: Admin, view: View<State>): Promise<Block[]> {
	const found = await open(admin, view.state);
	const { form } = found;
	const s = form.settings;
	const at = deadlineParts(s.deadline);
	const emails = allFields(form).filter((f) => f.type === "email");
	const offsets = OFFSETS.includes(at.offset) ? OFFSETS : [...OFFSETS, at.offset];
	return [
		actions(back(view)),
		header(`${form.name}: settings`),
		...stale(view, found),
		note("After the deadline, only people with a late pass can register or edit. Leave the date empty for no deadline."),
		{
			type: "form",
			block_id: view.formId("settings"),
			fields: [
				textField("name", "Form name", form.name),
				textField("slug", "Slug (lowercase letters, digits and dashes)", form.slug),
				{ type: "date_input", action_id: "date", label: "Deadline date", initial_value: at.date },
				textField("time", "Deadline time (24-hour)", at.time),
				selectField("offset", "Deadline time zone on that date", offsets.map((o) => ({ label: `UTC${o}`, value: o })), at.offset),
				selectField("emailField", "Email address question, for broadcasts", [{ label: "First email question", value: "" }, ...emails.map((f) => ({ label: `${f.label} (${f.name})`, value: f.name }))], s.emailField ?? ""),
				textField("submitLabel", "Confirm button", s.submitLabel),
				textField("declineLabel", "Decline button", s.declineLabel),
				textField("confirmationMessage", "Confirmation message", s.confirmationMessage, true),
			],
			submit: { label: "Save settings", action_id: "saveSettings" },
		},
	];
}

// ── Pages of the form ──

async function pages(admin: Admin, view: View<State>): Promise<Block[]> {
	const found = await open(admin, view.state);
	const { form } = found;
	return [
		actions(back(view)),
		header(`${form.name}: pages`),
		...stale(view, found),
		note("Split a long form into pages. Move a question past the top or bottom of its page to put it on the next one."),
		{
			type: "form",
			block_id: view.formId("titles"),
			fields: form.pages.map((p, i) => textField(`title${i}`, `Page ${i + 1} title (optional)`, p.title ?? "")),
			submit: { label: "Save titles", action_id: "saveTitles" },
		},
		actions(
			...(form.pages.length < MAX_PAGES ? [button("addPage", "Add page", view.value())] : []),
			...(form.pages.length > 1
				? form.pages.map((p, i) =>
						button("removePage", `Remove page ${i + 1}`, view.value(String(i)), {
							style: "danger",
							...confirm(`Remove page ${i + 1}?`, p.fields.length ? `Its ${p.fields.length} question${p.fields.length === 1 ? "" : "s"} will be removed too.` : "It has no questions.", "Remove"),
						}),
					)
				: []),
		),
	];
}

// ── One question ──

async function add(admin: Admin, view: View<State>): Promise<Block[]> {
	const { form } = await open(admin, view.state);
	return [
		actions(back(view)),
		header("Add question"),
		{
			type: "form",
			block_id: view.formId("add"),
			fields: [
				selectField("type", "Type", BUILDER_FIELD_TYPES, "text"),
				...(form.pages.length > 1
					? [selectField("page", "Page", form.pages.map((p, i) => ({ label: p.title ? `${i + 1}: ${p.title}` : String(i + 1), value: String(i) })), String(form.pages.length - 1))]
					: []),
			],
			submit: { label: "Continue", action_id: "startQuestion" },
		},
	];
}

/** One option a line. The stored value always shows, so rewording a label doesn't quietly change it. */
const optionLine = (o: FieldOption) => `${o.label} | ${o.value}`;
const optionValue = (label: string) => autoName(label) || label;

function readOptions(input: string, before: FieldOption[]): FieldOption[] {
	return input
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => {
			// An untouched line keeps its option exactly, whatever is in it.
			const same = before.find((o) => optionLine(o) === line);
			if (same) return same;
			// Reworded: the value is still the end of the line, even if it has a bar in it.
			const reworded = before.filter((o) => line.endsWith(` | ${o.value}`)).sort((a, b) => b.value.length - a.value.length)[0];
			if (reworded) return { label: line.slice(0, -` | ${reworded.value}`.length).trim(), value: reworded.value };
			const bar = line.lastIndexOf("|");
			if (bar < 0) return { label: line, value: optionValue(line) };
			const label = line.slice(0, bar).trim();
			return { label, value: line.slice(bar + 1).trim() || optionValue(label) };
		});
}

const OPS: Array<{ label: string; value: FieldCondition["op"] }> = [
	{ label: "is answered", value: "filled" },
	{ label: "is not answered", value: "empty" },
	{ label: "is", value: "eq" },
	{ label: "is not", value: "neq" },
];

/** The question on screen: a stored one (perhaps switching type), or a new one. */
function target(def: FormDefinition, s: State) {
	if (!s.field) {
		const type = s.type ?? "text";
		const pi = Math.min(Math.max(s.page ?? def.pages.length - 1, 0), def.pages.length - 1);
		const earlier = def.pages.slice(0, pi + 1).flatMap((p) => p.fields);
		return { isNew: true, pi, fi: -1, earlier, field: { id: "", type, label: "", name: "", required: false, width: "full" } as Question };
	}
	const { pi, fi, field } = find(def, s.field);
	const all = allFields(def);
	return { isNew: false, pi, fi, earlier: all.slice(0, all.indexOf(field)), field: s.type ? { ...field, type: s.type } : field };
}

const controllers = (earlier: Question[]) => earlier.filter((f) => f.type !== "heading");

async function question(admin: Admin, view: View<State>): Promise<Block[]> {
	const found = await open(admin, view.state);
	const { isNew, earlier, field: f } = target(found.form, view.state);
	const heading = f.type === "heading";
	const asked = controllers(earlier);
	const c = f.condition;
	const check = f.validation ?? {};
	const fields: FormField[] = [
		textField("label", heading ? "Heading" : "Question", f.label),
		textField("name", "Answer key, used in exports (leave empty to make one from the question)", f.name),
		...(heading ? [] : [toggleField("required", "Required", f.required)]),
		textField("helpText", "Help text", f.helpText ?? "", true),
		...(WITH_OPTIONS.has(f.type) ? [textField("options", f.options?.length ? "Options, one per line, as Label | stored value. When you reword one, keep its stored value, or earlier answers stop matching" : "Options, one per line. To set what's stored, write Label | value", (f.options ?? []).map(optionLine).join("\n"), true)] : []),
		...(WITH_PLACEHOLDER.has(f.type) ? [textField("placeholder", "Placeholder", f.placeholder ?? "")] : []),
		...(heading || f.type === "agreement" ? [] : [textField("defaultValue", "Default value", f.defaultValue ?? "")]),
		...(WITH_LENGTH.has(f.type) ? [numberField("minLength", "Minimum length", check.minLength), numberField("maxLength", "Maximum length", check.maxLength)] : []),
		...(f.type === "number" ? [numberField("min", "Minimum", check.min), numberField("max", "Maximum", check.max)] : []),
		...(f.type === "agreement"
			? [
					textField("agreementTitle", "Agreement title", f.agreement?.title ?? ""),
					textField("agreementBody", "Agreement text (Markdown)", f.agreement?.body ?? "", true),
					textField("agreementVersion", "Agreement version (change it when the text changes, such as today's date)", f.agreement?.version ?? ""),
				]
			: []),
		selectField("width", "Width", [{ label: "Full", value: "full" }, { label: "Half", value: "half" }], f.width),
		...(heading || !asked.length
			? []
			: [
					selectField("when", "Ask when", [{ label: "Always", value: "" }, ...asked.map((q) => ({ label: `${q.label} (${q.name})`, value: q.name }))], c?.field ?? ""),
					{ ...selectField("op", "Condition", OPS, c?.op ?? "filled"), condition: { field: "when", neq: "" } },
					{ ...textField("value", "Answer to compare with, for “is” and “is not”", c?.value ?? ""), condition: { field: "when", neq: "" } },
				]),
	];
	return [
		actions(
			back(view, isNew ? "Cancel" : "Back to the form"),
			...(isNew
				? []
				: [
						{
							type: "menu" as const,
							action_id: "changeType",
							label: `Type: ${typeLabel(f.type)}`,
							items: BUILDER_FIELD_TYPES.filter((t) => t.value !== f.type).map((t) => ({ label: t.label, value: view.value(t.value) })),
						},
						button("removeQuestion", "Remove question", view.value(), {
							style: "danger",
							...confirm("Remove this question?", "Its answers will no longer appear in Registrations or the CSV. Conditions that depend on it are removed too.", "Remove"),
						}),
					]),
		),
		header(isNew ? `New question: ${typeLabel(f.type)}` : f.label),
		...stale(view, found),
		...(view.state.type && !isNew ? [note(`The type changes to ${typeLabel(f.type)} when you save.`)] : []),
		{ type: "form", block_id: view.formId("question"), fields, submit: { label: isNew ? "Add question" : "Save question", action_id: "saveQuestion" } },
	];
}

const optional = (value: string) => value || undefined;
const count = (values: Values, key: string) => (typeof values[key] === "number" ? values[key] : undefined);

/** The question as submitted. Settings its type doesn't show are left out. */
function readQuestion(def: FormDefinition, t: ReturnType<typeof target>, values: Values): Question {
	const { field: before, earlier } = t;
	const { type } = before;
	const label = str(values, "label");
	const taken = new Set(allFields(def).filter((f) => f.id !== before.id).map((f) => f.name));
	let name = str(values, "name");
	if (!name) {
		const base = autoName(label) || "question";
		name = base;
		for (let n = 2; taken.has(name); n++) name = `${base.slice(0, 60)}_${n}`;
	}
	const when = controllers(earlier).find((q) => q.name === str(values, "when"));
	const op = OPS.find((o) => o.value === values.op)?.value ?? "filled";
	const typed = str(values, "value");
	// Options are compared by value; the organizer may well type the label.
	const compare = when?.options?.find((o) => o.value === typed) ?? when?.options?.find((o) => o.label === typed);
	return cleanField({
		id: before.id || crypto.randomUUID(),
		type,
		label,
		name,
		required: values.required === true,
		width: values.width === "half" ? "half" : "full",
		helpText: optional(str(values, "helpText")),
		placeholder: WITH_PLACEHOLDER.has(type) ? optional(str(values, "placeholder")) : undefined,
		defaultValue: optional(str(values, "defaultValue")),
		validation: { minLength: count(values, "minLength"), maxLength: count(values, "maxLength"), min: count(values, "min"), max: count(values, "max") },
		options: readOptions(str(values, "options"), before.options ?? []),
		agreement: type === "agreement" ? { title: str(values, "agreementTitle"), body: str(values, "agreementBody"), version: str(values, "agreementVersion") } : undefined,
		condition: when ? { field: when.name, op, ...(op === "eq" || op === "neq" ? { value: compare?.value ?? typed } : {}) } : undefined,
	} as Question);
}

export const formPage: Page<State> = {
	min: ADMIN,
	what: "build the registration form",
	state,
	start: START,
	actions: {
		async create(admin, _s, { values }) {
			const name = str(values, "name");
			if (!name) throw GatheringError.badRequest("Give the form a name.");
			const def = parseFormDefinition({ ...NEW_FORM, name, slug: slugify(name) || `form-${crypto.randomUUID().slice(0, 8)}` });
			const { id, revision } = await saveForm(admin.storage.forms, null, def, admin.now);
			return { state: { view: "edit", id, rev: revision }, done: "Form created. Add questions, then make it active from the list of forms." };
		},
		open: async (_admin, _s, { arg }) => ({ state: { view: "edit", id: arg } }),
		async activate(admin, s, { arg }) {
			await activateForm(admin.storage.forms, admin.kv, arg, admin.now);
			return { state: s.cursor ? START : s, done: "That form is active. Guests register with it now." };
		},
		async move(admin, s, { arg }) {
			const [direction, ...id] = arg.split(":");
			return { state: await change(admin, s, (def) => move(def, id.join(":"), direction!)), done: savedNote("Moved.") };
		},
		async saveSettings(admin, s, { values }) {
			const next = await change(admin, s, (def) => ({
				...def,
				name: str(values, "name"),
				slug: str(values, "slug"),
				settings: {
					deadline: readDeadline(values, def.settings.deadline),
					submitLabel: str(values, "submitLabel"),
					declineLabel: str(values, "declineLabel"),
					confirmationMessage: str(values, "confirmationMessage"),
					emailField: str(values, "emailField") || null,
				},
			}));
			return { state: next, done: savedNote("Settings saved.") };
		},
		async saveTitles(admin, s, { values }) {
			const next = await change(admin, s, (def) => ({
				...def,
				pages: def.pages.map(({ fields }, i) => ({ ...(str(values, `title${i}`) ? { title: str(values, `title${i}`) } : {}), fields })),
			}));
			return { state: { ...next, view: "pages" }, done: savedNote("Titles saved.") };
		},
		async addPage(admin, s) {
			const next = await change(admin, s, (def) => ({ ...def, pages: [...def.pages, { fields: [] }] }));
			return { state: { ...next, view: "pages" }, done: "Page added." };
		},
		async removePage(admin, s, { arg }) {
			const next = await change(admin, s, (def) => ({ ...def, pages: def.pages.filter((_, i) => String(i) !== arg) }));
			return { state: { ...next, view: "pages" }, done: savedNote("Page removed.") };
		},
		async startQuestion(_admin, s, { values }) {
			const type = FIELD_TYPES.find((t) => t === values.type) ?? "text";
			const page = Number.parseInt(str(values, "page"), 10);
			const { field: _f, ...rest } = s;
			return { state: { ...rest, view: "question", type, ...(Number.isInteger(page) ? { page } : {}) } };
		},
		async changeType(_admin, s, { arg }) {
			const type = FIELD_TYPES.find((t) => t === arg);
			return type ? { state: { ...s, type } } : {};
		},
		async saveQuestion(admin, s, { values }) {
			let label = "";
			const next = await change(admin, s, (def) => {
				const t = target(def, s);
				const saved = readQuestion(def, t, values);
				label = saved.label;
				if (t.isNew) return { ...def, pages: def.pages.map((p, i) => (i === t.pi ? { ...p, fields: [...p.fields, saved] } : p)) };
				// `updateField` carries a new answer key through to conditions; then drop what the old type left behind.
				const renamed = updateField(def, t.pi, t.fi, saved);
				return { ...renamed, pages: renamed.pages.map((p, i) => (i === t.pi ? { ...p, fields: p.fields.map((f, j) => (j === t.fi ? saved : f)) } : p)) };
			});
			return { state: next, done: savedNote(`${s.field ? "Saved" : "Added"} “${label}”.`) };
		},
		async removeQuestion(admin, s) {
			const next = await change(admin, s, (def) => {
				const { pi, fi } = find(def, s.field);
				return { ...def, pages: def.pages.map((p, i) => (i === pi ? { ...p, fields: p.fields.filter((_, j) => j !== fi) } : p)) };
			});
			return { state: next, done: savedNote("Question removed.") };
		},
	},
	async render(admin, view) {
		switch (view.state.view) {
			case "list":
				return forms(admin, view);
			case "edit":
				return overview(admin, view);
			case "settings":
				return settings(admin, view);
			case "pages":
				return pages(admin, view);
			case "add":
				return add(admin, view);
			case "question":
				return question(admin, view);
		}
	},
};
