import { describe, expect, it } from "vitest";

import type { FormDefinition, FormField } from "../src/forms/types.js";
import { emailOf, findEmailField, isEmail } from "../src/messaging/email.js";
import type { Registration } from "../src/storage.js";

const f = (name: string, type: FormField["type"]): FormField => ({ id: name, name, type, label: name, required: false, width: "full" });

function form(fields: FormField[], emailField?: string | null): FormDefinition {
	return {
		name: "R",
		slug: "r",
		pages: [{ fields: fields.slice(0, 1) }, { fields: fields.slice(1) }],
		settings: { deadline: null, submitLabel: "Go", declineLabel: "No", confirmationMessage: "", ...(emailField !== undefined ? { emailField } : {}) },
	};
}

const reg = (answers: Registration["answers"]): Registration => ({
	did: "did:plc:a",
	handle: null,
	formId: "f",
	formVersion: 1,
	status: "confirmed",
	answers,
	agreements: {},
	agreedAt: null,
	createdAt: "t",
	updatedAt: "t",
});

describe("findEmailField", () => {
	it("prefers the named field, else the first email-type field across pages", () => {
		expect(findEmailField(form([f("name", "text"), f("work", "email"), f("home", "email")], "home"))).toBe("home");
		expect(findEmailField(form([f("name", "text"), f("work", "email"), f("home", "email")]))).toBe("work");
		expect(findEmailField(form([f("name", "text"), f("work", "email")], null))).toBe("work");
		expect(findEmailField(form([f("name", "text")]))).toBeNull();
	});
});

describe("emailOf", () => {
	const def = form([f("name", "text"), f("email", "email")]);
	it("returns the trimmed address", () => {
		expect(emailOf(def, reg({ email: "  a@example.com " }))).toBe("a@example.com");
	});
	it("is null for blank, missing, non-string or invalid answers", () => {
		expect(emailOf(def, reg({ email: "" }))).toBeNull();
		expect(emailOf(def, reg({}))).toBeNull();
		expect(emailOf(def, reg({ email: 3 }))).toBeNull();
		expect(emailOf(def, reg({ email: "not an address" }))).toBeNull();
		expect(emailOf(form([f("name", "text")]), reg({ email: "a@example.com" }))).toBeNull();
	});
});

describe("isEmail", () => {
	it("accepts plain addresses and rejects the rest", () => {
		expect(isEmail("a@b.co")).toBe(true);
		expect(isEmail("a b@c.co")).toBe(false);
		expect(isEmail("a@b")).toBe(false);
		expect(isEmail("@b.co")).toBe(false);
	});
});
