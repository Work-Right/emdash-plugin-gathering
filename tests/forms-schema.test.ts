import { describe, expect, it } from "vitest";

import { visibleFields } from "../src/forms/conditions.js";
import { parseFormDefinition } from "../src/forms/schema.js";
import type { FormDefinition, FormField } from "../src/forms/types.js";

function field(overrides: Partial<FormField> & Pick<FormField, "name" | "type">): FormField {
	return { id: overrides.name, label: overrides.name, required: false, width: "full", ...overrides };
}

function form(fields: FormField[], extra: Partial<FormDefinition> = {}): FormDefinition {
	return {
		name: "Registration",
		slug: "registration",
		pages: [{ fields }],
		settings: { deadline: null, submitLabel: "I'm in", declineLabel: "Can't make it", confirmationMessage: "See you there." },
		...extra,
	};
}

const valid = form([
	field({ name: "name", type: "text", required: true }),
	field({ name: "travel", type: "radio", options: [{ label: "Fly", value: "fly" }, { label: "Drive", value: "drive" }] }),
	field({ name: "flight", type: "text", condition: { field: "travel", op: "eq", value: "fly" } }),
	field({ name: "waiver", type: "agreement", required: true, agreement: { title: "Waiver", body: "Text", version: "2026-08-25" } }),
	field({ name: "intro", type: "heading" }),
]);

function rejects(def: unknown, message: RegExp) {
	expect(() => parseFormDefinition(def)).toThrow(message);
}

describe("parseFormDefinition", () => {
	it("accepts a valid definition", () => {
		expect(parseFormDefinition(valid)).toEqual(valid);
	});
	it("rejects bad names and slugs", () => {
		rejects(form([field({ name: "Bad Name", type: "text" })]), /name/i);
		rejects(form([field({ name: "ok", type: "text" })], { slug: "Not OK" }), /slug/i);
	});
	it("rejects duplicate names across pages", () => {
		rejects(
			{ ...valid, pages: [{ fields: [field({ name: "a", type: "text" })] }, { fields: [field({ name: "a", type: "email" })] }] },
			/duplicate/i,
		);
	});
	it("requires options for choice fields, with unique values", () => {
		rejects(form([field({ name: "pick", type: "select" })]), /option/i);
		rejects(
			form([field({ name: "pick", type: "radio", options: [{ label: "A", value: "a" }, { label: "B", value: "a" }] })]),
			/option/i,
		);
	});
	it("requires an agreement document for agreement fields", () => {
		rejects(form([field({ name: "waiver", type: "agreement" })]), /agreement/i);
	});
	it("rejects conditions that reference later or unknown fields", () => {
		rejects(
			form([
				field({ name: "a", type: "text", condition: { field: "b", op: "filled" } }),
				field({ name: "b", type: "text" }),
			]),
			/condition/i,
		);
		rejects(form([field({ name: "a", type: "text", condition: { field: "zzz", op: "filled" } })]), /condition/i);
	});
	it("rejects regex validation patterns entirely", () => {
		rejects(form([field({ name: "a", type: "text", validation: { pattern: "^[0-9]+$" } as never })]), /pattern|unrecognized/i);
	});
	it("rejects file fields and unknown types", () => {
		rejects(form([field({ name: "a", type: "file" as never })]), /type/i);
	});
	it("rejects a non-ISO deadline", () => {
		rejects({ ...valid, settings: { ...valid.settings, deadline: "next friday" } }, /deadline/i);
	});
	it("caps the number of fields", () => {
		const many = Array.from({ length: 201 }, (_, i) => field({ name: `f${i}`, type: "text" }));
		rejects(form(many), /200/);
	});
});

describe("visibleFields", () => {
	it("hides fields whose condition fails, transitively", () => {
		const def = form([
			field({ name: "travel", type: "radio", options: [{ label: "Fly", value: "fly" }, { label: "Drive", value: "drive" }] }),
			field({ name: "flight", type: "text", condition: { field: "travel", op: "eq", value: "fly" } }),
			field({ name: "seat", type: "text", condition: { field: "flight", op: "filled" } }),
		]);
		const names = (answers: Record<string, unknown>) =>
			visibleFields(def, answers as never).map((f) => f.name);
		expect(names({ travel: "fly", flight: "UA1" })).toEqual(["travel", "flight", "seat"]);
		// Driving hides flight, so seat is hidden even though a stale flight value was posted.
		expect(names({ travel: "drive", flight: "UA1" })).toEqual(["travel"]);
	});
	it("supports neq, empty and array values", () => {
		const def = form([
			field({ name: "diet", type: "checkbox-group", options: [{ label: "Vegan", value: "vegan" }, { label: "Other", value: "other" }] }),
			field({ name: "dietOther", type: "text", condition: { field: "diet", op: "eq", value: "other" } }),
			field({ name: "noDiet", type: "text", condition: { field: "diet", op: "empty" } }),
			field({ name: "notVegan", type: "text", condition: { field: "diet", op: "neq", value: "vegan" } }),
		]);
		const names = (answers: Record<string, unknown>) =>
			visibleFields(def, answers as never).map((f) => f.name);
		expect(names({ diet: ["other"] })).toEqual(["diet", "dietOther", "notVegan"]);
		expect(names({ diet: [] })).toEqual(["diet", "noDiet", "notVegan"]);
		expect(names({ diet: ["vegan"] })).toEqual(["diet"]);
	});
	it("a hidden controller hides its dependants for every op, including neq and empty, down the chain", () => {
		const def = form([
			field({ name: "travel", type: "radio", options: [{ label: "Fly", value: "fly" }, { label: "Drive", value: "drive" }] }),
			field({ name: "flight_needed", type: "radio", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], condition: { field: "travel", op: "eq", value: "fly" } }),
			field({ name: "flight_seat", type: "text", required: true, condition: { field: "flight_needed", op: "neq", value: "no" } }),
			field({ name: "why_not", type: "text", condition: { field: "flight_needed", op: "empty" } }),
			field({ name: "seat_notes", type: "text", condition: { field: "flight_seat", op: "empty" } }),
		]);
		const names = (answers: Record<string, unknown>) =>
			visibleFields(def, answers as never).map((f) => f.name);
		// Driving hides flight_needed, so neither its neq nor its empty dependant shows, nor theirs.
		expect(names({ travel: "drive" })).toEqual(["travel"]);
		// Visible controller: the same ops behave as before.
		expect(names({ travel: "fly" })).toEqual(["travel", "flight_needed", "flight_seat", "why_not", "seat_notes"]);
		expect(names({ travel: "fly", flight_needed: "no" })).toEqual(["travel", "flight_needed"]);
		expect(names({ travel: "fly", flight_needed: "yes", flight_seat: "12A" })).toEqual(["travel", "flight_needed", "flight_seat"]);
	});
});

describe("settings.emailField", () => {
	const withEmail = (emailField: unknown) =>
		form([field({ name: "name", type: "text" }), field({ name: "contact", type: "email" })], {
			settings: { ...valid.settings, emailField } as FormDefinition["settings"],
		});

	it("accepts a field of type email, or none", () => {
		expect(parseFormDefinition(withEmail("contact")).settings.emailField).toBe("contact");
		expect(parseFormDefinition(withEmail(null)).settings.emailField).toBeNull();
		expect(parseFormDefinition(valid).settings.emailField).toBeUndefined();
	});

	it("rejects a field that isn't an email field or doesn't exist", () => {
		rejects(withEmail("name"), /email field/i);
		rejects(withEmail("nope"), /email field/i);
	});
});
