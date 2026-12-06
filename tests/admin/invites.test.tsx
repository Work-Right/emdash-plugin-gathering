// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { InvitesPage } from "../../src/admin/invites.js";
import { stubApi } from "./harness.js";

const DID = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";

function api(opts: { role?: number } = {}) {
	const lists: Record<string, Array<{ id: string; invite: Record<string, unknown> }>> = {
		allow: [
			{ id: "allow:alice.test", invite: { kind: "allow", handle: "alice.test", did: DID, createdAt: "2026-12-01T00:00:00Z" } },
			{ id: "allow:bob.test", invite: { kind: "allow", handle: "bob.test", did: null, createdAt: "2026-12-02T00:00:00Z" } },
		],
		latePass: [],
	};
	return stubApi(
		{
			"invites/list": (b) => ({ invites: lists[(b as { kind: string }).kind] }),
			"invites/add": () => ({ added: ["carol.test"], skipped: ["not a handle"] }),
			"invites/remove": () => ({ removed: true }),
		},
		opts,
	);
}

describe("Invites page", () => {
	it("lists the allowlist with pinned DIDs", async () => {
		api();
		render(<InvitesPage />);
		const row = (await screen.findByText("alice.test")).closest("tr")!;
		expect(within(row).getByText(DID)).toBeTruthy();
		const bob = screen.getByText("bob.test").closest("tr")!;
		expect(within(bob).getByText("Not signed in yet")).toBeTruthy();
	});

	it("bulk-adds pasted handles and reports what was skipped", async () => {
		const stub = api();
		render(<InvitesPage />);
		await screen.findByText("alice.test");
		fireEvent.change(screen.getByLabelText("Add handles or DIDs"), { target: { value: "@carol.test, not a handle\n" } });
		fireEvent.click(screen.getByRole("button", { name: "Add to allowlist" }));
		await waitFor(() => expect(stub.callsTo("invites/add")).toHaveLength(1));
		expect(stub.callsTo("invites/add")[0]!.body).toEqual({ kind: "allow", entries: ["@carol.test", "not", "a", "handle"] });
		expect(await screen.findByText(/Added 1\. Skipped 1: not a handle/)).toBeTruthy();
	});

	it("switches to late passes", async () => {
		const stub = api();
		render(<InvitesPage />);
		await screen.findByText("alice.test");
		fireEvent.click(screen.getByRole("button", { name: "Late passes" }));
		expect(await screen.findByText("No late passes yet.")).toBeTruthy();
		expect(stub.callsTo("invites/list").at(-1)!.body).toEqual({ kind: "latePass" });
	});

	it("ignores a slow response for the tab you've left", async () => {
		let release: (() => void) | null = null;
		stubApi({
			"invites/list": (b) =>
				(b as { kind: string }).kind === "allow"
					? new Promise((r) => (release = () => r({ invites: [{ id: "allow:slow.test", invite: { kind: "allow", handle: "slow.test", did: null, createdAt: "t" } }] })))
					: { invites: [] },
		});
		render(<InvitesPage />);
		await waitFor(() => expect(release).not.toBeNull());
		fireEvent.click(await screen.findByRole("button", { name: "Late passes" }));
		expect(await screen.findByText("No late passes yet.")).toBeTruthy();
		release!();
		await new Promise((r) => setTimeout(r, 20));
		expect(screen.queryByText("slow.test")).toBeNull();
		expect(screen.getByText("No late passes yet.")).toBeTruthy();
	});

	it("removes after confirmation", async () => {
		const stub = api();
		vi.stubGlobal("confirm", vi.fn(() => true));
		render(<InvitesPage />);
		await screen.findByText("alice.test");
		fireEvent.click(screen.getByRole("button", { name: "Remove alice.test" }));
		await waitFor(() => expect(stub.callsTo("invites/remove")[0]!.body).toEqual({ id: "allow:alice.test" }));
	});

	it("shows Editors an access notice instead of the list", async () => {
		const stub = api({ role: 40 });
		render(<InvitesPage />);
		expect(await screen.findByText(/Only Admins can manage invites/)).toBeTruthy();
		expect(stub.callsTo("invites/list")).toHaveLength(0);
	});
});
