import { describe, expect, it } from "vitest";

import { cleanField, forwardConditions, NEW_FORM, reconcile, updateField } from "../src/forms/edit.js";
import type { FormDefinition, FormField } from "../src/forms/types.js";

const field = (over: Partial<FormField> & Pick<FormField, "name">): FormField => ({ id: over.name, type: "text", label: over.name, required: false, width: "full", ...over });
const form = (...pages: FormField[][]): FormDefinition => ({ ...NEW_FORM, name: "F", slug: "f", pages: pages.map((fields) => ({ fields })) });

describe("updateField", () => {
	it("carries a rename to conditions on every page, and to the email setting", () => {
		const d = form([field({ name: "mail", type: "email" })], [field({ name: "b", condition: { field: "mail", op: "filled" } }), field({ name: "c", condition: { field: "b", op: "filled" } })]);
		const next = updateField({ ...d, settings: { ...d.settings, emailField: "mail" } }, 0, 0, { name: "email" });
		expect(next.settings.emailField).toBe("email");
		expect(next.pages[1]!.fields.map((f) => f.condition?.field)).toEqual(["email", "b"]);
	});

	it("clears the email setting when the field stops being an email, even while renamed", () => {
		const d = form([field({ name: "mail", type: "email" })]);
		expect(updateField({ ...d, settings: { ...d.settings, emailField: "mail" } }, 0, 0, { name: "x", type: "text" }).settings.emailField).toBeNull();
	});
});

it("reconcile drops conditions and an email setting that name missing fields", () => {
	const d = form([field({ name: "b", condition: { field: "gone", op: "filled" } })]);
	const next = reconcile({ ...d, settings: { ...d.settings, emailField: "gone" } });
	expect(next.settings.emailField).toBeNull();
	expect(next.pages[0]!.fields[0]!.condition).toBeUndefined();
});

it("forwardConditions names a condition that comes before its question", () => {
	expect(forwardConditions(form([field({ name: "b", condition: { field: "a", op: "filled" } })], [field({ name: "a" })]))).toEqual([expect.stringMatching(/^b depends on “a”/)]);
	expect(forwardConditions(form([field({ name: "a" }), field({ name: "b", condition: { field: "a", op: "filled" } })]))).toEqual([]);
});

it("cleanField drops leftovers from an earlier type", () => {
	expect(cleanField(field({ name: "a", type: "heading", required: true, options: [], placeholder: "", validation: { min: undefined }, condition: { field: "b", op: "filled" } }))).toEqual({
		id: "a", type: "heading", label: "a", name: "a", required: false, width: "full",
	});
});
