// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { RegistrationsPage } from "../../src/admin/registrations.js";
import { fail, stubApi } from "./harness.js";

const ALICE = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";

const form = {
	name: "Registration",
	slug: "registration",
	status: "active",
	version: 2,
	settings: { deadline: null, submitLabel: "I'm in", declineLabel: "Can't make it", confirmationMessage: "" },
	pages: [
		{
			fields: [
				{ id: "h", type: "heading", label: "About you", name: "about", required: false, width: "full" },
				{ id: "n", type: "text", label: "Name", name: "name", required: true, width: "full" },
				{ id: "d", type: "checkbox-group", label: "Diet", name: "diet", required: false, width: "full", options: [{ label: "Vegan", value: "vegan" }, { label: "Other", value: "other" }] },
				{ id: "w", type: "agreement", label: "Waiver", name: "waiver", required: true, width: "full", agreement: { title: "Waiver", body: "…", version: "v1" } },
			],
		},
	],
};

const reg = (did: string, handle: string, status: string, name: string) => ({
	did,
	handle,
	formId: "f1",
	formVersion: 2,
	status,
	answers: { name, diet: ["vegan"] },
	agreements: { waiver: "v1" },
	agreedAt: "2026-12-01T00:00:00Z",
	createdAt: "2026-12-01T00:00:00Z",
	updatedAt: "2026-12-02T00:00:00Z",
});

function api(opts: { role?: number; edit?: (body: unknown) => unknown } = {}) {
	return stubApi(
		{
			"forms/list": () => ({ forms: [{ id: "f1", form }], activeFormId: "f1" }),
			"registrations/list": () => ({
				formId: "f1",
				form,
				registrations: [reg(ALICE, "alice.test", "confirmed", "Alice"), reg(BOB, "bob.test", "declined", "Bob")],
				counts: { confirmed: 1, declined: 1 },
			}),
			"registrations/edit": opts.edit ?? ((b) => ({ registration: { ...reg(ALICE, "alice.test", "confirmed", "x"), answers: (b as { answers: unknown }).answers } })),
			"registrations/export": () => new Response("handle,did\r\n", { headers: { "content-disposition": 'attachment; filename="registration-registrations.csv"' } }),
		},
		opts,
	);
}

describe("Registrations page", () => {
	it("shows counts and the ledger", async () => {
		api();
		render(<RegistrationsPage />);
		expect(await screen.findByText("alice.test")).toBeTruthy();
		expect(screen.getByText("1 confirmed")).toBeTruthy();
		expect(screen.getByText("1 declined")).toBeTruthy();
		expect(within(screen.getByText("bob.test").closest("tr")!).getByText("Declined")).toBeTruthy();
	});

	it("edits a registrant's answers from the form definition and shows field errors", async () => {
		let attempt = 0;
		const stub = api({
			edit: (b) => (++attempt === 1 ? fail(400, "Check the highlighted fields.", { errors: { name: "Required." } }) : { registration: { ...reg(ALICE, "alice.test", "confirmed", "A"), answers: (b as { answers: unknown }).answers } }),
		});
		render(<RegistrationsPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit alice.test" }));
		const name = screen.getByLabelText("Name") as HTMLInputElement;
		expect(name.value).toBe("Alice");
		expect(screen.getByText("About you")).toBeTruthy();
		expect(screen.getByText(/Accepted version v1/)).toBeTruthy();
		fireEvent.change(name, { target: { value: "" } });
		fireEvent.click(screen.getByLabelText("Other"));
		fireEvent.click(screen.getByRole("button", { name: "Save answers" }));
		expect(await screen.findByText("Required.")).toBeTruthy();
		expect(stub.callsTo("registrations/edit")[0]!.body).toEqual({ did: ALICE, answers: { name: "", diet: ["vegan", "other"] } });
		fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Alice C" } });
		fireEvent.click(screen.getByRole("button", { name: "Save answers" }));
		expect(await screen.findByText("Saved alice.test.")).toBeTruthy();
	});

	it("downloads the CSV through the admin fetch helper", async () => {
		const stub = api();
		const create = vi.fn(() => "blob:csv");
		vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
		const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
		render(<RegistrationsPage />);
		await screen.findByText("alice.test");
		fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
		await waitFor(() => expect(click).toHaveBeenCalled());
		expect(stub.callsTo("registrations/export")[0]!.body).toEqual({ formId: "f1" });
	});

	it("shows an error instead of spinning when the ledger can't load", async () => {
		stubApi({
			"forms/list": () => ({ forms: [{ id: "f1", form }], activeFormId: "f1" }),
			"registrations/list": () => fail(500, "Storage read failed."),
		});
		render(<RegistrationsPage />);
		expect(await screen.findByText("Storage read failed.")).toBeTruthy();
		expect(screen.queryByRole("progressbar")).toBeNull();
	});

	it("explains when no form is active", async () => {
		stubApi({
			"forms/list": () => ({ forms: [], activeFormId: null }),
		});
		render(<RegistrationsPage />);
		expect(await screen.findByText("No registration form yet.")).toBeTruthy();
	});

	it("shows Editors an access notice", async () => {
		api({ role: 40 });
		render(<RegistrationsPage />);
		expect(await screen.findByText(/Only Admins can see registrations/)).toBeTruthy();
	});
});
