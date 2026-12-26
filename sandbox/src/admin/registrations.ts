import * as v from "valibot";

import { registrationsCsv } from "../../../src/csv.js";
import { GatheringError } from "../../../src/errors.js";
import { allFields } from "../../../src/forms/conditions.js";
import { getActiveForm, getForm } from "../../../src/forms/store.js";
import type { FormField as Question } from "../../../src/forms/types.js";
import { editRegistration } from "../../../src/registrations.js";
import type { Registration, StoredForm } from "../../../src/storage.js";
import { integer, object } from "../../../src/validation.js";
import { actions, banner, type Block, button, countNodes, type FormField, header, jsonBytes, note, numberField, selectField, textField, toggleField } from "./blocks.js";
import { ADMIN, type Admin, go, type Page, pager, ROWS, type Values, type View } from "./page.js";

const text = v.optional(v.string());
const state = object({
	view: v.picklist(["list", "edit", "csv"]),
	/** The form chosen from the menu; the active one otherwise. */
	form: text,
	cursor: text,
	did: text,
	part: v.optional(integer),
	/** Where this part of the CSV starts. */
	csv: text,
	/** What was on screen (see `seenNow`), so nothing newer is overwritten or mixed in. */
	seen: text,
});
type State = v.InferOutput<typeof state>;

const START: State = { view: "list" };
const who = (r: Registration) => r.handle ?? r.did;
const statusLabel = (r: Registration) => (r.status === "confirmed" ? "Confirmed" : "Declined");
/** Back to the list as it was. */
const list = ({ form, cursor }: State): State => ({ view: "list", ...(form ? { form } : {}), ...(cursor ? { cursor } : {}) });

async function counts(admin: Admin, formId: string) {
	const [confirmed, declined] = await Promise.all((["confirmed", "declined"] as const).map((status) => admin.storage.registrations.count({ formId, status })));
	return { confirmed: confirmed!, declined: declined! };
}

async function chosen(admin: Admin, s: State): Promise<{ id: string; form: StoredForm } | null> {
	if (!s.form) return getActiveForm(admin.storage.forms, admin.kv);
	const found = await getForm(admin.storage.forms, s.form);
	if (!found) throw GatheringError.notFound("Form not found.");
	return found;
}

// ── Answers ──

const key = (q: Question) => `a:${q.name}`;

/**
 * One question as an input holding `value`. The question's type or options may
 * have changed since it was answered: what still fits is converted, as saving
 * would, and what doesn't is named, because saving drops it.
 */
function answerField(q: Question, value: unknown): FormField {
	const text = value === null || value === undefined ? "" : String(value);
	const was = (fits: boolean) => (fits || !text ? q.label : `${q.label} (was “${text.slice(0, 200)}”)`);
	const label = q.label;
	switch (q.type) {
		case "select":
		case "radio": {
			const options = [{ label: "—", value: "" }, ...(q.options ?? [])];
			// An answer whose option was removed since stays visible until someone changes it.
			if (!options.some((o) => o.value === text)) options.push({ label: `${text} (no longer an option)`, value: text });
			return selectField(key(q), label, options, text);
		}
		case "checkbox":
			return toggleField(key(q), was(typeof value === "boolean"), value === true);
		case "checkbox-group": {
			const picked = (Array.isArray(value) ? value : text ? [text] : []) as string[];
			const options = q.options ?? [];
			// EmDash refuses the whole page for a ticked value that isn't an option.
			const known = picked.filter((p) => options.some((o) => o.value === p));
			const gone = picked.filter((p) => !known.includes(p));
			return { type: "checkbox", action_id: key(q), label: gone.length ? `${label} (no longer options: ${gone.join(", ").slice(0, 200)})` : label, options, initial_value: known };
		}
		case "number": {
			const n = text.trim() ? Number(text) : Number.NaN;
			return numberField(key(q), was(Number.isFinite(n)), Number.isFinite(n) ? n : undefined);
		}
		case "date": {
			const ok = /^\d{4}-\d{2}-\d{2}$/.test(text);
			return { type: "date_input", action_id: key(q), label: was(ok), initial_value: ok ? text : "" };
		}
		default:
			return textField(key(q), label, text, q.type === "textarea");
	}
}

/** Answer inputs in one part, well under what a response may hold. */
const PART = { nodes: 1200, bytes: 180 * 1024 };
/** Room for the longest answer the form takes (2,000 characters, or 320), at three bytes each. */
const answerBytes = (q: Question) => (q.type === "textarea" ? 6000 : 1000);

/**
 * The questions an organizer can answer, in parts small enough to show. Sized
 * by the form alone, so a part holds the same questions when it's saved.
 */
export function answerParts(form: StoredForm): Question[][] {
	const parts: Question[][] = [[]];
	let nodes = 0;
	let bytes = 0;
	for (const q of allFields(form)) {
		if (q.type === "heading" || q.type === "agreement") continue;
		const empty = answerField(q, null);
		const size = { nodes: countNodes(empty) + (q.type === "checkbox-group" ? (q.options?.length ?? 0) : 3), bytes: jsonBytes(empty) + answerBytes(q) };
		if ((nodes + size.nodes > PART.nodes || bytes + size.bytes > PART.bytes) && parts.at(-1)!.length) {
			parts.push([]);
			nodes = 0;
			bytes = 0;
		}
		nodes += size.nodes;
		bytes += size.bytes;
		parts.at(-1)!.push(q);
	}
	return parts;
}

const partOf = (form: StoredForm, s: State) => {
	const parts = answerParts(form);
	const index = Math.min(Math.max(s.part ?? 0, 0), parts.length - 1);
	return { index, count: parts.length, questions: parts[index]! };
};

/** A cleared number input sends nothing, so a question that was on screen without a value is an empty answer. */
function postedAnswers(questions: Question[], values: Values): Record<string, unknown> {
	return Object.fromEntries(questions.map((q) => [q.name, values[key(q)] ?? (q.type === "checkbox-group" ? [] : q.type === "checkbox" ? false : null)]));
}

async function theirForm(admin: Admin, s: State) {
	const registration = s.did ? await admin.storage.registrations.get(s.did) : null;
	if (!registration) throw GatheringError.notFound("Registration not found.");
	const found = await getForm(admin.storage.forms, registration.formId);
	if (!found) throw GatheringError.notFound("The form they answered is gone.");
	return { registration, form: found.form };
}

/** Changes whenever the form's questions or this registration do. */
const seenNow = (form: StoredForm, registration?: Registration) => `${form.version}${registration ? `@${registration.updatedAt}` : ""}`;

async function editor(admin: Admin, view: View<State>): Promise<Block[]> {
	const { registration, form } = await theirForm(admin, view.state);
	const { seen, ...rest } = view.state;
	const now = seenNow(form, registration);
	const stale = view.refused !== null && seen !== now;
	const { index, count, questions } = partOf(form, view.state);
	const typed = view.refused?.values;
	const agreements = allFields(form).filter((q) => q.type === "agreement");
	const turn = (label: string, part: number) => go(view, label, { ...rest, part });
	return [
		actions(go(view, "Back to registrations", list(view.state))),
		header(`Editing ${who(registration)}`),
		note(
			`${statusLabel(registration)}. You can change their answers, but only the guest can confirm, decline or accept an agreement.` +
				(registration.status === "declined" ? " They declined, so required questions can stay empty." : ""),
		),
		{ type: "fields", fields: [{ label: "DID", value: registration.did }, ...agreements.slice(0, 50).map((q) => ({ label: q.label, value: accepted(q, registration) }))] },
		...(count > 1 ? [note(`Part ${index + 1} of ${count}. Save each part before moving to another.`)] : []),
		...(allFields(form).some((q) => q.condition) ? [note("Answers to questions this guest wouldn't be shown are dropped when you save.")] : []),
		...(stale ? [banner("These answers or the form have changed since you opened them.", undefined, "alert"), actions(go(view, "Load the latest version", rest))] : []),
		{
			type: "form",
			block_id: view.formId("answers", { ...rest, seen: now }),
			// EmDash keeps what was typed in a refused form, except that checkboxes go back to their first value on screen.
			fields: questions.map((q) => answerField(q, typed && q.type === "checkbox-group" ? typed[key(q)] : registration.answers[q.name])),
			submit: { label: "Save answers", action_id: "save" },
		},
		...(count > 1 ? [actions(...(index > 0 ? [turn("Previous part", index - 1)] : []), ...(index < count - 1 ? [turn("Next part", index + 1)] : []))] : []),
	];
}

function accepted(q: Question, r: Registration): string {
	const version = Object.hasOwn(r.agreements, q.name) ? r.agreements[q.name] : undefined;
	if (!version) return "Not accepted";
	return `Accepted version ${version}${q.agreement && q.agreement.version !== version ? ` (current is ${q.agreement.version})` : ""}`;
}

// ── CSV ──

/** One text box: under EmDash's 64 KB a string, with room for JSON escapes. */
const CSV_BYTES = 60 * 1024;

async function csv(admin: Admin, view: View<State>): Promise<Block[]> {
	const found = await chosen(admin, view.state);
	if (!found) throw GatheringError.notFound("No registration form is active.");
	const cursor = view.state.csv;
	const seen = seenNow(found.form);
	// Only the first part has headings, so every part needs the same columns.
	if (cursor && view.state.seen !== seen) throw GatheringError.conflict("The form changed while you were copying the CSV, so its columns may have too. Show the CSV again and start from the first part.");
	// Oldest change first: someone who edits meanwhile moves to a later part, so they can repeat but never go missing.
	const read = (limit: number) =>
		admin.storage.registrations.query({ where: { formId: found.id }, orderBy: { updatedAt: "asc" }, limit, ...(cursor ? { cursor } : {}) });
	const render = (rows: Registration[]) => {
		const all = registrationsCsv(found.form, rows);
		return cursor ? all.slice(all.indexOf("\r\n") + 2) : all;
	};
	/** How many of the first rows fit in the box. */
	const fitting = (rows: Registration[]) => {
		let fit = 0;
		for (let low = 1, high = rows.length; low <= high; ) {
			const middle = (low + high) >> 1;
			if (jsonBytes(render(rows.slice(0, middle))) <= CSV_BYTES) [fit, low] = [middle, middle + 1];
			else high = middle - 1;
		}
		return fit;
	};
	// Read again with a limit that fits, so the rows shown and the cursor after them come from the same read.
	let page = await read(100);
	let fit = fitting(page.items.map((i) => i.data));
	for (let tries = 0; fit < page.items.length && page.items.length > 1; tries++) {
		if (tries === 5) throw GatheringError.conflict("Registrations are changing too fast to export. Try again in a moment.");
		page = await read(Math.max(fit, 1));
		fit = fitting(page.items.map((i) => i.data));
	}
	const rows = page.items.map((i) => i.data);
	const tooLong = rows.length > 0 && fit === 0 ? rows[0]! : null;
	const next = page.hasMore ? page.cursor : undefined;
	const box = render(tooLong ? [] : rows);
	return [
		actions(go(view, "Back to registrations", list(view.state))),
		header(`${found.form.name}: CSV`),
		note(
			`EmDash can't download files from this page yet. Copy the text below into a file ending in .csv.${next || cursor ? " It comes in parts: paste each one straight after the last." : ""}`,
		),
		...(tooLong ? [banner(`${who(tooLong)} isn't in this part.`, "Their answers are too long to show here. Open their registration to read them.", "alert")] : []),
		{
			type: "form",
			block_id: view.formId("csv"),
			fields: [textField("csv", "CSV", box, true)],
			submit: { label: "Done", action_id: "csvDone" },
		},
		...(next ? [actions(go(view, "Next part", { ...view.state, csv: next, seen }, "primary"))] : []),
	];
}

// ── List ──

async function registrations(admin: Admin, view: View<State>): Promise<Block[]> {
	const s = view.state;
	// Newest forms first; one page of them is plenty for a menu.
	const forms = (await admin.storage.forms.query({ orderBy: { updatedAt: "desc" }, limit: ROWS })).items;
	if (!forms.length) {
		return [
			header("Registrations"),
			{
				type: "empty",
				title: "No registration form yet.",
				description: "Build one, then make it active.",
				actions: [{ type: "link", label: "Registration form", target: { kind: "plugin-page", path: "/form" }, appearance: "primary" }],
			},
		];
	}
	const active = await getActiveForm(admin.storage.forms, admin.kv);
	const shown = s.form ? await chosen(admin, s) : (active ?? { id: forms[0]!.id, form: forms[0]!.data });
	const { id, form } = shown!;
	const [tally, page] = await Promise.all([
		counts(admin, id),
		admin.storage.registrations.query({ where: { formId: id }, orderBy: { updatedAt: "desc" }, limit: ROWS, ...(s.cursor ? { cursor: s.cursor } : {}) }),
	]);
	const here: State = { ...s, form: id };
	return [
		header("Registrations"),
		note(`${form.name}${id === active?.id ? " (active)" : ""}`),
		{ type: "stats", items: [{ label: "Confirmed", value: tally.confirmed }, { label: "Declined", value: tally.declined }] },
		actions(
			go(view, "Show CSV", { view: "csv", form: id }),
			...(forms.length > 1
				? [
						{
							type: "menu" as const,
							action_id: "form",
							label: "Another form",
							items: forms.filter((f) => f.id !== id).map((f) => ({ label: f.id === active?.id ? `${f.data.name} (active)` : f.data.name, value: view.value(f.id) })),
						},
					]
				: []),
		),
		{
			type: "table",
			page_action_id: "go",
			empty_text: "No one has registered yet.",
			columns: [
				{ key: "who", label: "Who" },
				{ key: "status", label: "Status", format: "badge" },
				{ key: "agreed", label: "Agreed", format: "relative_time" },
				{ key: "updated", label: "Updated", format: "relative_time" },
				{ key: "edit", label: "", format: "element" },
			],
			rows: page.items.map(({ data }) => ({
				who: who(data),
				status: statusLabel(data),
				agreed: data.agreedAt ?? "",
				updated: data.updatedAt,
				edit: button("edit", "Edit", view.value(data.did, here)),
			})),
		},
		...pager({ ...view, state: here }, page),
	];
}

export const registrationsPage: Page<State> = {
	min: ADMIN,
	what: "see registrations",
	state,
	start: START,
	actions: {
		form: async (_admin, _s, { arg }) => ({ state: { view: "list", form: arg } }),
		edit: async (_admin, s, { arg }) => ({ state: { ...list(s), view: "edit", did: arg } }),
		csvDone: async (_admin, s) => ({ state: list(s) }),
		async save(admin, s, { values }) {
			const { registration, form } = await theirForm(admin, s);
			if (s.seen !== seenNow(form, registration)) {
				throw GatheringError.conflict("Their answers or the form changed since you opened this, so nothing was saved. What you typed is still here to copy. Load the latest version, then make your change again.");
			}
			const { count, questions } = partOf(form, s);
			const only = new Set(questions.map((q) => q.name));
			const res = await editRegistration(admin.storage.registrations, { did: registration.did, form, raw: postedAnswers(questions, values), now: admin.now, only });
			const label = (name: string) => allFields(form).find((q) => q.name === name)?.label ?? name;
			if (!res.ok) {
				const messages = Object.entries(res.errors as Record<string, string>).map(([name, message]) => `${label(name)}: ${message}`);
				throw GatheringError.badRequest(messages.slice(0, 10).join(" "));
			}
			const missing = Object.keys(res.pending ?? {}).map(label);
			const done = `Saved ${who(res.registration)}.${missing.length ? ` Still to fix in other parts: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? "…" : ""}` : ""}`;
			const { seen: _seen, ...rest } = s;
			return count > 1 ? { state: rest, done } : { state: list(s), done };
		},
	},
	async render(admin, view) {
		if (view.state.view === "edit") return editor(admin, view);
		if (view.state.view === "csv") return csv(admin, view);
		return registrations(admin, view);
	},
};

/** Dashboard widget: the active form's counts. */
export const registrationsWidget: Page<Record<string, never>> = {
	min: ADMIN,
	what: "see registration counts",
	state: object({}) as never,
	start: {},
	actions: {},
	async render(admin) {
		const active = await getActiveForm(admin.storage.forms, admin.kv);
		if (!active) return [note("No registration form is active.")];
		const { confirmed, declined } = await counts(admin, active.id);
		return [{ type: "stats", items: [{ label: "Confirmed", value: confirmed }, { label: "Declined", value: declined }] }];
	},
};

