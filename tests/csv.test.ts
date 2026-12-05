import { describe, expect, it } from "vitest";

import { registrationsCsv, toCsv } from "../src/csv.js";
import type { FormDefinition, FormField } from "../src/forms/types.js";
import type { Registration } from "../src/storage.js";

describe("toCsv", () => {
	it("quotes commas, quotes and newlines; ends rows with CRLF", () => {
		expect(toCsv([["a,b", 'say "hi"', "line\nbreak", null, 7]])).toBe(
			'"a,b","say ""hi""","line\nbreak",,7\r\n',
		);
	});
	it("neutralizes formula triggers", () => {
		expect(toCsv([["=SUM(A1)", "+1", "-1", "@cmd", "\tx", "\rx", "ok"]])).toBe(
			"'=SUM(A1),'+1,'-1,'@cmd,'\tx,\"'\rx\",ok\r\n",
		);
	});
});

function field(o: Partial<FormField> & Pick<FormField, "name" | "type">): FormField {
	return { id: o.name, label: o.name, required: false, width: "full", ...o };
}

const form: FormDefinition = {
	name: "R",
	slug: "r",
	settings: { deadline: null, submitLabel: "Go", declineLabel: "No", confirmationMessage: "" },
	pages: [
		{
			fields: [
				field({ name: "intro", type: "heading" }),
				field({ name: "name", type: "text" }),
				field({ name: "diet", type: "checkbox-group", options: [{ label: "V", value: "vegan" }, { label: "K", value: "kosher" }] }),
				field({ name: "amount", type: "number" }),
				field({ name: "ride", type: "checkbox" }),
				field({ name: "waiver", type: "agreement", agreement: { title: "W", body: "b", version: "w1" } }),
			],
		},
		{ fields: [field({ name: "added_later", type: "text" })] },
	],
};

const reg: Registration = {
	did: "did:plc:a",
	handle: "a.test",
	formId: "f",
	formVersion: 1,
	status: "confirmed",
	answers: { name: "A, B", diet: ["vegan", "kosher"], amount: 450, ride: true },
	agreements: { waiver: "w1" },
	agreedAt: "2026-08-30T00:00:00Z",
	createdAt: "c",
	updatedAt: "u",
};

describe("registrationsCsv", () => {
	it("derives columns from the definition, in order, skipping headings", () => {
		const [header, row] = registrationsCsv(form, [reg]).trim().split("\r\n");
		expect(header).toBe("handle,did,status,name,diet,amount,ride,added_later,agreement:waiver,agreed_at,updated_at");
		expect(row).toBe('a.test,did:plc:a,confirmed,"A, B",vegan; kosher,450,yes,,w1,2026-08-30T00:00:00Z,u');
	});
	it("renders false as no and missing agreements as empty", () => {
		const declined: Registration = { ...reg, status: "declined", answers: { ride: false }, agreements: {}, agreedAt: null, handle: null };
		const row = registrationsCsv(form, [declined]).trim().split("\r\n")[1];
		expect(row).toBe(",did:plc:a,declined,,,,no,,,,u");
	});
});
