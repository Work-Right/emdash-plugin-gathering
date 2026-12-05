import { describe, expect, it } from "vitest";

import type { FormDefinition, FormField } from "../src/forms/types.js";
import { validateAnswers } from "../src/forms/validate.js";

function field(overrides: Partial<FormField> & Pick<FormField, "name" | "type">): FormField {
	return { id: overrides.name, label: overrides.name, required: false, width: "full", ...overrides };
}

function form(fields: FormField[]): FormDefinition {
	return {
		name: "R",
		slug: "r",
		pages: [{ fields }],
		settings: { deadline: null, submitLabel: "Go", declineLabel: "No", confirmationMessage: "" },
	};
}

const choices = [
	{ label: "A", value: "a" },
	{ label: "B", value: "b" },
];

describe("validateAnswers coercion", () => {
	it("trims strings, blanks to null, and caps length", () => {
		const def = form([field({ name: "t", type: "text" }), field({ name: "long", type: "textarea" }), field({ name: "blank", type: "text" })]);
		const { answers, errors } = validateAnswers(def, { t: `  ${"x".repeat(400)}  `, long: "y".repeat(3000), blank: "   " });
		expect(errors).toEqual({});
		expect((answers.t as string).length).toBe(320);
		expect((answers.long as string).length).toBe(2000);
		expect(answers.blank).toBeNull();
	});
	it("coerces numbers, checkboxes and checkbox groups", () => {
		const def = form([
			field({ name: "n", type: "number" }),
			field({ name: "bad", type: "number" }),
			field({ name: "c", type: "checkbox" }),
			field({ name: "off", type: "checkbox" }),
			field({ name: "g", type: "checkbox-group", options: choices }),
		]);
		const { answers, errors } = validateAnswers(def, { n: "42", bad: "abc", c: "on", g: ["a", "zzz", "a", "b"] });
		expect(answers).toEqual({ n: 42, bad: null, c: true, off: false, g: ["a", "b"] });
		expect(errors).toEqual({ bad: "Enter a number." });
	});
	it("ignores unknown keys and heading fields", () => {
		const def = form([field({ name: "h", type: "heading" }), field({ name: "t", type: "text" })]);
		const { answers } = validateAnswers(def, { t: "x", h: "nope", extra: "nope" });
		expect(answers).toEqual({ t: "x" });
	});
});

describe("validateAnswers rules", () => {
	it("enforces required, including checkbox = true", () => {
		const def = form([field({ name: "t", type: "text", required: true }), field({ name: "c", type: "checkbox", required: true })]);
		expect(validateAnswers(def, {}).errors).toEqual({ t: "Required.", c: "Required." });
	});
	it("validates email, url, date and choices", () => {
		const def = form([
			field({ name: "e", type: "email" }),
			field({ name: "u", type: "url" }),
			field({ name: "d", type: "date" }),
			field({ name: "s", type: "select", options: choices }),
		]);
		expect(validateAnswers(def, { e: "nope", u: "javascript:alert(1)", d: "12/04/2026", s: "c" }).errors).toEqual({
			e: "Enter a valid email.",
			u: "Enter a web address starting with https://.",
			d: "Enter a date as YYYY-MM-DD.",
			s: "Choose one of the listed options.",
		});
		expect(
			validateAnswers(def, { e: "a@b.co", u: "https://example.com", d: "2026-12-04", s: "a" }).errors,
		).toEqual({});
	});
	it("applies length and range rules", () => {
		const def = form([
			field({ name: "t", type: "text", validation: { minLength: 3, maxLength: 5 } }),
			field({ name: "n", type: "number", validation: { min: 1, max: 10 } }),
		]);
		expect(validateAnswers(def, { t: "ab", n: "11" }).errors).toEqual({
			t: "Use at least 3 characters.",
			n: "Use a number no more than 10.",
		});
		expect(validateAnswers(def, { t: "abcdef", n: "0" }).errors).toEqual({
			t: "Use at most 5 characters.",
			n: "Use a number of at least 1.",
		});
	});
	it("does not require or keep hidden fields", () => {
		const def = form([
			field({ name: "travel", type: "radio", options: [{ label: "Fly", value: "fly" }, { label: "Drive", value: "drive" }] }),
			field({ name: "flight", type: "text", required: true, condition: { field: "travel", op: "eq", value: "fly" } }),
		]);
		const res = validateAnswers(def, { travel: "drive", flight: "UA1" });
		expect(res.errors).toEqual({});
		expect(res.answers).toEqual({ travel: "drive" });
		expect(validateAnswers(def, { travel: "fly" }).errors).toEqual({ flight: "Required." });
	});
});

describe("validateAnswers agreements", () => {
	const def = form([
		field({ name: "waiver", type: "agreement", required: true, agreement: { title: "Waiver", body: "…", version: "v2" } }),
		field({ name: "coc", type: "agreement", required: true, agreement: { title: "CoC", body: "…", version: "v1" } }),
	]);
	it("records accepted versions outside answers", () => {
		const res = validateAnswers(def, { waiver: "on", coc: true });
		expect(res.errors).toEqual({});
		expect(res.answers).toEqual({});
		expect(res.agreements).toEqual({ waiver: "v2", coc: "v1" });
	});
	it("requires acceptance", () => {
		expect(validateAnswers(def, { waiver: "on" }).errors).toEqual({ coc: "Please read and accept this." });
	});
	it("skipRequired lets required fields be empty but keeps type and format checks", () => {
		const def = form([field({ name: "name", type: "text", required: true }), field({ name: "email", type: "email", required: true })]);
		expect(validateAnswers(def, {}, { skipRequired: true }).errors).toEqual({});
		expect(validateAnswers(def, { email: "nope" }, { skipRequired: true }).errors).toEqual({ email: "Enter a valid email." });
		expect(validateAnswers(def, {}).errors).toEqual({ name: "Required.", email: "Required." });
	});

	it("skipAgreements neither requires nor records them (organizer edits)", () => {
		const res = validateAnswers(def, { waiver: "on" }, { skipAgreements: true });
		expect(res.errors).toEqual({});
		expect(res.agreements).toEqual({});
	});
});
