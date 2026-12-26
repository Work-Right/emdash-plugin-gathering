// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it } from "vitest";

import { ADMIN_PAGES, ADMIN_WIDGETS } from "../../src/admin-config.js";
import { pages, widgets } from "../../src/admin/index.js";
import { RegistrationsWidget } from "../../src/admin/widget.js";
import { WhosComingPage } from "../../src/admin/whos-coming.js";
import { fail, stubApi } from "./harness.js";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const C = "did:plc:cccccccccccccccccccccccc";

function api(opts: { role?: number } = {}) {
	return stubApi(
		{
			"featured/list": () => ({
				attendees: [
					{ did: A, name: "Ada", handle: "ada.test", shown: true, blurb: "Builds feeds" },
					{ did: B, name: "Bo", handle: null, shown: true, blurb: "" },
					{ did: C, name: null, handle: null, shown: false, blurb: "" },
				],
				blurbMax: 140,
			}),
			"featured/set": (b) => ({ card: b }),
			"featured/move": () => ({ moved: true }),
		},
		opts,
	);
}

describe("Who's coming page", () => {
	it("lists confirmed registrants, shown cards first, with reordering only for shown ones", async () => {
		api();
		render(<WhosComingPage />);
		const ada = (await screen.findByText("Ada")).closest("li")!;
		expect((within(ada).getByLabelText("Show Ada on the site") as HTMLInputElement).checked).toBe(true);
		expect((within(ada).getByRole("button", { name: "Move Ada up" }) as HTMLButtonElement).disabled).toBe(true);
		const nameless = screen.getByText(C).closest("li")!;
		expect(within(nameless).queryByRole("button", { name: /Move/ })).toBeNull();
	});

	it("falls back to the saved handle when there's no name, and still shows the DID", async () => {
		stubApi({ "featured/list": () => ({ attendees: [{ did: C, name: null, handle: "cy.test", shown: false, blurb: "" }], blurbMax: 140 }) });
		render(<WhosComingPage />);
		expect(await screen.findByLabelText("Show cy.test on the site")).toBeTruthy();
		expect(screen.getByLabelText("Blurb for cy.test")).toBeTruthy();
		expect(screen.getByText(C)).toBeTruthy();
	});

	it("toggles a card, edits a blurb with a live counter, and reorders", async () => {
		const stub = api();
		render(<WhosComingPage />);
		await screen.findByText("Ada");
		fireEvent.click(screen.getByLabelText(`Show ${C} on the site`));
		await waitFor(() => expect(stub.callsTo("featured/set")[0]!.body).toEqual({ did: C, shown: true }));

		const blurb = screen.getByLabelText("Blurb for Bo");
		fireEvent.change(blurb, { target: { value: "x".repeat(141) } });
		expect(screen.getByText("141 / 140")).toBeTruthy();
		expect((screen.getByRole("button", { name: "Save blurb for Bo" }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.change(blurb, { target: { value: "Runs a labeler" } });
		fireEvent.click(screen.getByRole("button", { name: "Save blurb for Bo" }));
		await waitFor(() => expect(stub.callsTo("featured/set")[1]!.body).toEqual({ did: B, blurb: "Runs a labeler" }));

		fireEvent.click(screen.getByRole("button", { name: "Move Bo up" }));
		await waitFor(() => expect(stub.callsTo("featured/move")[0]!.body).toEqual({ did: B, direction: "up" }));
	});

	it("keeps an unsaved blurb when the card is shown or hidden", async () => {
		let adaShown = true;
		stubApi({
			"featured/list": () => ({ attendees: [{ did: A, name: "Ada", handle: null, shown: adaShown, blurb: "Builds feeds" }], blurbMax: 140 }),
			"featured/set": (b) => ((adaShown = Boolean((b as { shown?: boolean }).shown)), { card: b }),
		});
		render(<WhosComingPage />);
		await screen.findByText("Ada");
		fireEvent.change(screen.getByLabelText("Blurb for Ada"), { target: { value: "Draft blurb" } });
		fireEvent.click(screen.getByLabelText("Show Ada on the site"));
		await new Promise((r) => setTimeout(r, 30));
		expect((screen.getByLabelText("Blurb for Ada") as HTMLInputElement).value).toBe("Draft blurb");
	});

	it("shows Editors an access notice", async () => {
		api({ role: 40 });
		render(<WhosComingPage />);
		expect(await screen.findByText(/Only Admins can curate who's coming/)).toBeTruthy();
	});
});

describe("Registrations widget", () => {
	it("shows the active form's counts to Admins", async () => {
		stubApi({ "registrations/list": () => ({ formId: "f1", form: { name: "Registration" }, registrations: [], counts: { confirmed: 12, declined: 3 } }) });
		render(<RegistrationsWidget />);
		expect(await screen.findByText("12")).toBeTruthy();
		expect(screen.getByText("3")).toBeTruthy();
	});

	it("says when no form is active", async () => {
		stubApi({ "registrations/list": () => fail(404, "No registration form is active.") });
		render(<RegistrationsWidget />);
		expect(await screen.findByText("No registration form is active.")).toBeTruthy();
	});

	it("tells Editors the counts are for Admins, without asking the API", async () => {
		const stub = stubApi({}, { role: 40 });
		render(<RegistrationsWidget />);
		expect(await screen.findByText("Registration counts are visible to Admins.")).toBeTruthy();
		expect(stub.calls).toHaveLength(0);
	});
});

describe("admin exports", () => {
	it("has a component for every declared page and widget", () => {
		expect(Object.keys(pages ?? {}).sort()).toEqual(ADMIN_PAGES.map((p) => p.path).sort());
		expect(Object.keys(widgets ?? {}).sort()).toEqual(ADMIN_WIDGETS.map((w) => w.id).sort());
	});
});
