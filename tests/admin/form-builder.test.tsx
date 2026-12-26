// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { FormBuilderPage } from "../../src/admin/form-builder.js";
import { parseFormDefinition } from "../../src/forms/schema.js";
import { fail, stubApi } from "./harness.js";

const settings = { deadline: null, submitLabel: "I'm in", declineLabel: "Can't make it", confirmationMessage: "" };
const stored = (name: string, status: string, fields: unknown[] = []) => ({
	name,
	slug: name.toLowerCase().replace(/\s+/g, "-"),
	status,
	version: 3,
	createdAt: "2026-11-01T00:00:00Z",
	updatedAt: "2026-11-02T00:00:00Z",
	settings,
	pages: [{ fields }],
});

const existingFields = [
	{ id: "a", type: "radio", label: "Getting there", name: "travel", required: false, width: "full", options: [{ label: "Fly", value: "fly" }] },
	{ id: "b", type: "text", label: "Flight", name: "flight", required: false, width: "full", condition: { field: "travel", op: "eq", value: "fly" } },
];

function api(opts: { role?: number; save?: (b: unknown) => unknown; get?: () => unknown } = {}) {
	return stubApi(
		{
			"forms/list": () => ({
				forms: [
					{ id: "f1", form: stored("Registration", "active", existingFields) },
					{ id: "f2", form: stored("Next year", "draft") },
				],
				activeFormId: "f1",
			}),
			"forms/get": opts.get ?? (() => ({ id: "f1", form: stored("Registration", "active", existingFields), revision: "r1" })),
			"forms/save": opts.save ?? (() => ({ id: "new1", revision: "r9" })),
			"forms/activate": () => ({ activeFormId: "f2" }),
		},
		opts,
	);
}

describe("Form builder page", () => {
	it("lists forms and makes one active only after confirming", async () => {
		const stub = api();
		const confirm = vi.fn((_message: string) => true);
		vi.stubGlobal("confirm", confirm);
		render(<FormBuilderPage />);
		const row = (await screen.findByText("Next year")).closest("tr")!;
		expect(within(screen.getByText("Registration").closest("tr")!).getByText("Active")).toBeTruthy();
		fireEvent.click(within(row).getByRole("button", { name: "Make Next year active" }));
		expect(confirm.mock.calls[0]![0]).toMatch(/Registration will close/);
		await waitFor(() => expect(stub.callsTo("forms/activate")[0]!.body).toEqual({ id: "f2" }));
	});

	it("builds a new form with our field types and saves a valid definition", async () => {
		const stub = api();
		render(<FormBuilderPage />);
		fireEvent.click(await screen.findByRole("button", { name: "New form" }));
		fireEvent.change(screen.getByLabelText("Form name"), { target: { value: "Retreat 2027" } });
		expect((screen.getByLabelText("Slug") as HTMLInputElement).value).toBe("retreat-2027");

		const types = () => screen.getAllByLabelText("Type") as HTMLSelectElement[];
		fireEvent.click(screen.getByRole("button", { name: "Add field to page 1" }));
		fireEvent.change(screen.getAllByLabelText("Label").at(-1)!, { target: { value: "Full name" } });
		expect((screen.getAllByLabelText("Name").at(-1) as HTMLInputElement).value).toBe("full_name");
		expect([...types()[0]!.options].map((o) => o.value)).not.toContain("file");

		fireEvent.click(screen.getByRole("button", { name: "Add field to page 1" }));
		fireEvent.change(screen.getAllByLabelText("Label").at(-1)!, { target: { value: "Waiver" } });
		fireEvent.change(types().at(-1)!, { target: { value: "agreement" } });
		fireEvent.change(screen.getByLabelText("Agreement title"), { target: { value: "Liability waiver" } });
		fireEvent.change(screen.getByLabelText("Agreement text"), { target: { value: "By attending…" } });
		fireEvent.change(screen.getByLabelText("Agreement version"), { target: { value: "2027-01" } });

		fireEvent.click(screen.getByRole("button", { name: "Create form" }));
		await waitFor(() => expect(stub.callsTo("forms/save")).toHaveLength(1));
		const body = stub.callsTo("forms/save")[0]!.body as { id: null; revision: null; definition: unknown };
		expect(body).toMatchObject({ id: null, revision: null });
		const def = parseFormDefinition(body.definition);
		expect(def.pages[0]!.fields.map((f) => [f.type, f.name])).toEqual([
			["text", "full_name"],
			["agreement", "waiver"],
		]);
		expect(await screen.findByText(/Saved/)).toBeTruthy();
	});

	it("only offers earlier fields as a condition's controller", async () => {
		api();
		render(<FormBuilderPage />);
		fireEvent.click(within((await screen.findByText("Registration")).closest("tr")!).getByRole("button", { name: "Edit Registration" }));
		const showWhen = (await screen.findAllByLabelText("Show when")) as HTMLSelectElement[];
		expect([...showWhen[0]!.options].map((o) => o.text)).toEqual(["Always"]);
		expect([...showWhen[1]!.options].map((o) => o.text)).toEqual(["Always", "Getting there (travel)"]);
		expect(showWhen[1]!.value).toBe("travel");
	});

	it("keeps the email field setting and conditions consistent as fields change", async () => {
		const stub = api({
			get: () => ({
				id: "f1",
				form: {
					...stored("Registration", "active", [
						{ id: "e", type: "email", label: "Work email", name: "work_email", required: false, width: "full" },
						...existingFields,
					]),
					settings: { ...settings, emailField: "work_email" },
					pages: [
						{ fields: [{ id: "e", type: "email", label: "Work email", name: "work_email", required: false, width: "full" }, existingFields[0]] },
						{ fields: [existingFields[1]] },
					],
				},
				revision: "r1",
			}),
		});
		render(<FormBuilderPage />);
		fireEvent.click(within((await screen.findByText("Registration")).closest("tr")!).getByRole("button", { name: "Edit Registration" }));
		await screen.findByDisplayValue("Work email");
		// Retyping the name passes through "" and must not lose the setting.
		fireEvent.change(screen.getAllByLabelText("Name")[0]!, { target: { value: "" } });
		fireEvent.change(screen.getAllByLabelText("Name")[0]!, { target: { value: "email" } });
		expect((screen.getByLabelText("Email address field") as HTMLSelectElement).value).toBe("email");

		// Removing page 1 takes the email field and the condition's controller with it.
		vi.stubGlobal("confirm", vi.fn(() => true));
		fireEvent.click(screen.getByRole("button", { name: "Remove page 1" }));
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		await waitFor(() => expect(stub.callsTo("forms/save")).toHaveLength(1));
		const def = (stub.callsTo("forms/save")[0]!.body as { definition: { settings: { emailField: unknown }; pages: Array<{ fields: Array<{ condition?: unknown }> }> } }).definition;
		expect(def.settings.emailField).toBeNull();
		expect(def.pages[0]!.fields[0]!.condition).toBeUndefined();
	});

	it("keeps dependants' conditions while a controller's name is retyped", async () => {
		const stub = api();
		render(<FormBuilderPage />);
		fireEvent.click(within((await screen.findByText("Registration")).closest("tr")!).getByRole("button", { name: "Edit Registration" }));
		await screen.findByDisplayValue("Getting there");
		const name = screen.getAllByLabelText("Name")[0]!;
		fireEvent.change(name, { target: { value: "" } });
		fireEvent.change(name, { target: { value: "how" } });
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		await waitFor(() => expect(stub.callsTo("forms/save")).toHaveLength(1));
		const fields = (stub.callsTo("forms/save")[0]!.body as { definition: { pages: Array<{ fields: Array<{ name: string; condition?: { field: string } }> }> } }).definition.pages[0]!.fields;
		expect(fields[1]!.condition).toEqual({ field: "how", op: "eq", value: "fly" });
	});

	it("won't save a condition that points at a later field", async () => {
		const stub = api();
		render(<FormBuilderPage />);
		fireEvent.click(within((await screen.findByText("Registration")).closest("tr")!).getByRole("button", { name: "Edit Registration" }));
		await screen.findByDisplayValue("Getting there");
		fireEvent.click(screen.getByRole("button", { name: "Move Getting there down" }));
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		expect(await screen.findByText(/Flight depends on “travel”, which comes after it/)).toBeTruthy();
		expect(stub.callsTo("forms/save")).toHaveLength(0);
	});

	it("shows a conflict when someone else saved first, and reloads on request", async () => {
		let gets = 0;
		const stub = api({
			save: () => fail(409, "This form changed since you opened it."),
			get: () => ({ id: "f1", form: stored(++gets === 1 ? "Registration" : "Registration (theirs)", "active", existingFields), revision: `r${gets}` }),
		});
		render(<FormBuilderPage />);
		fireEvent.click(within((await screen.findByText("Registration")).closest("tr")!).getByRole("button", { name: "Edit Registration" }));
		await screen.findByDisplayValue("Registration");
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		expect(await screen.findByText(/Someone else saved this form/)).toBeTruthy();
		expect(stub.callsTo("forms/save")[0]!.body).toMatchObject({ id: "f1", revision: "r1" });
		fireEvent.click(screen.getByRole("button", { name: "Load their version" }));
		expect(await screen.findByDisplayValue("Registration (theirs)")).toBeTruthy();
	});

	it("lists the server's validation issues", async () => {
		api({ save: () => fail(400, 'Invalid form definition: Duplicate field name "x".', { issues: [{ path: "pages.0.fields", message: "Duplicate field name \"x\"." }] }) });
		render(<FormBuilderPage />);
		fireEvent.click(await screen.findByRole("button", { name: "New form" }));
		fireEvent.change(screen.getByLabelText("Form name"), { target: { value: "X" } });
		fireEvent.click(screen.getByRole("button", { name: "Create form" }));
		// Once, in the list: the banner doesn't repeat the server's joined-up copy.
		expect(await screen.findByText('Duplicate field name "x".')).toBeTruthy();
		expect(screen.getByText("The form wasn't saved. Fix these first:")).toBeTruthy();
		expect(screen.queryByText(/Invalid form definition/)).toBeNull();
	});

	it("shows Editors an access notice", async () => {
		api({ role: 40 });
		render(<FormBuilderPage />);
		expect(await screen.findByText(/Only Admins can build the registration form/)).toBeTruthy();
	});
});
