// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { InvitesPage } from "../../src/admin/invites.js";
import { fail, stubApi } from "./harness.js";

const DID = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const DANA = "did:plc:dddddddddddddddddddddddd";
const ERIN = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";

type Entry = { did: string; handle: string | null; email: string; status: "waiting" | "promoted"; createdAt: string; promotedAt: string | null };

function waitlistEntries(): Entry[] {
	return [
		{ did: DANA, handle: "dana.test", email: "dana@example.com", status: "waiting", createdAt: "2026-12-01T00:00:00Z", promotedAt: null },
		{ did: ERIN, handle: null, email: "erin@example.com", status: "promoted", createdAt: "2026-12-02T00:00:00Z", promotedAt: "2026-12-03T00:00:00Z" },
	];
}

const counts = (es: Entry[]) => ({ waiting: es.filter((e) => e.status === "waiting").length, promoted: es.filter((e) => e.status === "promoted").length });

function api(opts: { role?: number; waitlist?: Entry[]; promote?: () => unknown } = {}) {
	const waitlist = opts.waitlist ?? waitlistEntries();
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
			"waitlist/list": () => ({ entries: waitlist, counts: counts(waitlist) }),
			"waitlist/promote": (b) => {
				if (opts.promote) return opts.promote();
				const e = waitlist.find((w) => w.did === (b as { did: string }).did)!;
				e.status = "promoted";
				e.promotedAt = "2026-12-04T00:00:00Z";
				return { entry: e, invite: "added" };
			},
			"waitlist/remove": (b) => {
				const i = waitlist.findIndex((w) => w.did === (b as { did: string }).did);
				waitlist.splice(i, 1);
				return { removed: true };
			},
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
			"waitlist/list": () => ({ entries: [], counts: { waiting: 0, promoted: 0 } }),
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
		expect(stub.callsTo("waitlist/list")).toHaveLength(0);
	});
});

describe("Waitlist section", () => {
	const section = async () => within((await screen.findByRole("heading", { name: "Waitlist" })).closest("section")!);

	it("lists who asked in, with counts, emails and status", async () => {
		api();
		render(<InvitesPage />);
		const w = await section();
		expect(await w.findByText("1 waiting · 1 promoted")).toBeTruthy();
		const dana = w.getByText("dana.test").closest("tr")!;
		expect(within(dana).getByText("dana@example.com")).toBeTruthy();
		expect(within(dana).getByText("Waiting")).toBeTruthy();
		expect(within(dana).getByRole("button", { name: "Promote dana.test" })).toBeTruthy();
		// No handle: the DID stands in. Promoted rows have no Promote button.
		const erin = w.getByText(ERIN).closest("tr")!;
		expect(within(erin).getByText("Promoted")).toBeTruthy();
		expect(within(erin).queryByRole("button", { name: /Promote/ })).toBeNull();
	});

	it("shows an empty state", async () => {
		api({ waitlist: [] });
		render(<InvitesPage />);
		const w = await section();
		expect(await w.findByText("No one on the waitlist yet.")).toBeTruthy();
	});

	it("promotes after confirmation and refreshes the allowlist", async () => {
		const stub = api();
		const confirm = vi.fn((_message: string) => true);
		vi.stubGlobal("confirm", confirm);
		render(<InvitesPage />);
		const w = await section();
		fireEvent.click(await w.findByRole("button", { name: "Promote dana.test" }));
		await waitFor(() => expect(stub.callsTo("waitlist/promote")[0]!.body).toEqual({ did: DANA }));
		expect(confirm.mock.calls[0]![0]).toMatch(/dana\.test/);
		expect(await screen.findByText(/Promoted dana\.test: added to the allowlist/)).toBeTruthy();
		await waitFor(() => expect(stub.callsTo("invites/list").length).toBeGreaterThanOrEqual(2));
		expect(await w.findByText("0 waiting · 2 promoted")).toBeTruthy();
	});

	it("says so when the guest already had an invite", async () => {
		api({ promote: () => ({ entry: { ...waitlistEntries()[0]!, status: "promoted" }, invite: "existing" }) });
		vi.stubGlobal("confirm", vi.fn(() => true));
		render(<InvitesPage />);
		const w = await section();
		fireEvent.click(await w.findByRole("button", { name: "Promote dana.test" }));
		expect(await screen.findByText(/Promoted dana\.test: they already had an invite/)).toBeTruthy();
	});

	it("does nothing when promotion isn't confirmed", async () => {
		const stub = api();
		vi.stubGlobal("confirm", vi.fn(() => false));
		render(<InvitesPage />);
		const w = await section();
		fireEvent.click(await w.findByRole("button", { name: "Promote dana.test" }));
		await new Promise((r) => setTimeout(r, 20));
		expect(stub.callsTo("waitlist/promote")).toHaveLength(0);
	});

	it("removes after confirmation", async () => {
		const stub = api();
		vi.stubGlobal("confirm", vi.fn(() => true));
		render(<InvitesPage />);
		const w = await section();
		fireEvent.click(await w.findByRole("button", { name: "Remove dana.test from the waitlist" }));
		await waitFor(() => expect(stub.callsTo("waitlist/remove")[0]!.body).toEqual({ did: DANA }));
		await waitFor(() => expect(w.queryByText("dana.test")).toBeNull());
	});

	it("keeps the table when a reload after an action fails", async () => {
		const stub = api();
		vi.stubGlobal("confirm", vi.fn(() => true));
		render(<InvitesPage />);
		const w = await section();
		await w.findByText("dana.test");
		let lists = 0;
		const original = stub.fetchMock.getMockImplementation()!;
		stub.fetchMock.mockImplementation(async (input, init) => {
			if (String(input).endsWith("/waitlist/list") && ++lists >= 1) return fail(500, "Storage hiccup.");
			return original(input, init);
		});
		fireEvent.click(w.getByRole("button", { name: "Remove dana.test from the waitlist" }));
		expect(await w.findByText("Storage hiccup.")).toBeTruthy();
		expect(w.getByText(ERIN)).toBeTruthy();
		expect(w.queryByText("No one on the waitlist yet.")).toBeNull();
	});

	it("shows a failed promote as an error", async () => {
		api({ promote: () => fail(404, "Not on the waitlist.") });
		vi.stubGlobal("confirm", vi.fn(() => true));
		render(<InvitesPage />);
		const w = await section();
		fireEvent.click(await w.findByRole("button", { name: "Promote dana.test" }));
		expect(await w.findByText("Not on the waitlist.")).toBeTruthy();
	});
});
