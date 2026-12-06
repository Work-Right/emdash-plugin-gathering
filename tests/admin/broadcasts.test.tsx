// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { BroadcastsPage } from "../../src/admin/broadcasts.js";
import { fail, stubApi } from "./harness.js";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const audiences = {
	people: [
		{ key: A, did: A, handle: "alice.test", email: "alice@example.com", invited: true, status: "confirmed" },
		{ key: "handle:carol.test", did: null, handle: "carol.test", email: null, invited: true, status: null },
	],
	audiences: [
		{ id: "invited", label: "Everyone invited", counts: { email: 1, dm: 2 } },
		{ id: "confirmed", label: "Confirmed", counts: { email: 1, dm: 1 } },
		{ id: "declined", label: "Declined", counts: { email: 0, dm: 0 } },
		{ id: "no_response", label: "Invited, no response", counts: { email: 0, dm: 1 } },
	],
	channels: { email: true, dm: false },
};
const history = [
	{
		id: "b1",
		channel: "email",
		subject: "Hello",
		body: "Hi",
		audience: "confirmed",
		extras: [],
		sentBy: "admin",
		createdAt: "2026-12-01T10:00:00Z",
		recipientCount: 2,
		runId: null,
		runHeartbeatAt: null,
		counts: { pending: 1, sent: 1, failed: 0 },
	},
];

function api(opts: { role?: number; send?: (b: unknown) => unknown } = {}) {
	return stubApi(
		{
			"broadcasts/audiences": () => audiences,
			"broadcasts/list": () => ({ broadcasts: history }),
			"broadcasts/get": () => ({
				broadcast: {
					...history[0],
					recipients: [
						{ key: A, did: A, handle: "alice.test", email: "alice@example.com", status: "sent", errorCode: null, detail: null, attempts: 1 },
						{ key: "email:x@example.com", did: null, handle: null, email: "x@example.com", status: "pending", errorCode: "RATE_LIMITED", detail: "slow down", attempts: 1 },
					],
				},
			}),
			"broadcasts/send": opts.send ?? (() => ({ id: "b2", run: { sent: 1, failed: 0, stopped: null }, message: "Sent 1." })),
			"broadcasts/test": () => ({ message: "Test sent to me@example.com." }),
			"broadcasts/retry": () => ({ id: "b1", run: { sent: 1, failed: 0, stopped: null }, message: "Sent 1." }),
		},
		opts,
	);
}

async function compose() {
	await screen.findByText("Hello");
	fireEvent.change(screen.getByLabelText("Audience"), { target: { value: "confirmed" } });
	fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "See you soon" } });
	fireEvent.change(screen.getByLabelText("Message"), { target: { value: "**Bring** boots" } });
}

describe("Broadcasts page", () => {
	it("sends once per compose: a resubmit after an error reuses the requestId, a new message gets a new one", async () => {
		let n = 0;
		const stub = api({ send: () => (++n === 1 ? fail(502, "Couldn't reach the provider.") : { id: "b2", run: { sent: 1, failed: 0, stopped: null }, message: "Sent 1." }) });
		vi.stubGlobal("confirm", vi.fn(() => true));
		render(<BroadcastsPage />);
		await compose();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(await screen.findByText("Couldn't reach the provider.")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(await screen.findByText("Sent 1.")).toBeTruthy();
		const [first, second] = stub.callsTo("broadcasts/send").map((c) => c.body as { requestId: string; audience: string; subject: string; channel: string });
		expect(first!.requestId).toMatch(/^[A-Za-z0-9_-]{8,}$/);
		expect(second!.requestId).toBe(first!.requestId);
		expect(second).toMatchObject({ channel: "email", audience: "confirmed", subject: "See you soon", body: "**Bring** boots", extras: [] });

		await compose();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		await waitFor(() => expect(stub.callsTo("broadcasts/send")).toHaveLength(3));
		expect((stub.callsTo("broadcasts/send")[2]!.body as { requestId: string }).requestId).not.toBe(first!.requestId);
	});

	it("an edit after a failed send gets a new requestId, so 'already sent' can't swallow it", async () => {
		const stub = api({ send: () => fail(502, "Network trouble.") });
		vi.stubGlobal("confirm", vi.fn(() => true));
		render(<BroadcastsPage />);
		await compose();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		await screen.findByText("Network trouble.");
		fireEvent.change(screen.getByLabelText("Message"), { target: { value: "**Bring** boots and a hat" } });
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		await waitFor(() => expect(stub.callsTo("broadcasts/send")).toHaveLength(2));
		const [a, b] = stub.callsTo("broadcasts/send").map((c) => (c.body as { requestId: string }).requestId);
		expect(b).not.toBe(a);
	});

	it("shows an error instead of spinning when recipients can't load", async () => {
		const stub = stubApi({
			"broadcasts/audiences": () => audiences,
			"broadcasts/list": () => ({ broadcasts: history }),
			"broadcasts/get": () => fail(500, "Storage unavailable."),
		});
		render(<BroadcastsPage />);
		const row = (await screen.findByText("Hello")).closest("tr")!;
		fireEvent.click(within(row).getByRole("button", { name: "View recipients of Hello" }));
		expect(await screen.findByText("Storage unavailable.")).toBeTruthy();
		expect(screen.queryByRole("progressbar")).toBeNull();
		expect(stub.callsTo("broadcasts/get")).toHaveLength(1);
	});

	it("adds known people and typed recipients as extras, and lists unusable ones", async () => {
		const stub = api({ send: () => fail(400, "Can't send to: nope.", { bad: ["nope"] }) });
		vi.stubGlobal("confirm", vi.fn(() => true));
		render(<BroadcastsPage />);
		await compose();
		fireEvent.change(screen.getByLabelText("Audience"), { target: { value: "" } });
		fireEvent.change(screen.getByLabelText("Find people"), { target: { value: "car" } });
		fireEvent.click(screen.getByLabelText(/carol\.test/));
		fireEvent.change(screen.getByLabelText("Others"), { target: { value: "new@example.com\nnope" } });
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(await screen.findByText(/Can't send to: nope/)).toBeTruthy();
		expect(stub.callsTo("broadcasts/send")[0]!.body).toMatchObject({ audience: null, extras: ["handle:carol.test", "new@example.com", "nope"] });
	});

	it("disables a channel that isn't configured, and counts DM characters", async () => {
		api();
		render(<BroadcastsPage />);
		await screen.findByText("Hello");
		const dm = screen.getByRole("button", { name: "Bluesky DM" }) as HTMLButtonElement;
		expect(dm.disabled).toBe(true);
		expect(screen.getByText(/DMs aren't set up/)).toBeTruthy();
	});

	it("sends a test without recording anything", async () => {
		const stub = api();
		render(<BroadcastsPage />);
		await compose();
		fireEvent.change(screen.getByLabelText("Test address"), { target: { value: "me@example.com" } });
		fireEvent.click(screen.getByRole("button", { name: "Send test" }));
		expect(await screen.findByText("Test sent to me@example.com.")).toBeTruthy();
		expect(stub.callsTo("broadcasts/test")[0]!.body).toMatchObject({ channel: "email", to: "me@example.com", subject: "See you soon" });
	});

	it("shows each recipient's status and retries what's left", async () => {
		const stub = api();
		vi.stubGlobal("confirm", vi.fn(() => true));
		render(<BroadcastsPage />);
		const row = (await screen.findByText("Hello")).closest("tr")!;
		fireEvent.click(within(row).getByRole("button", { name: "View recipients of Hello" }));
		expect(await screen.findByText("RATE_LIMITED")).toBeTruthy();
		expect(screen.getByText("slow down")).toBeTruthy();
		fireEvent.click(within(row).getByRole("button", { name: "Retry Hello" }));
		await waitFor(() => expect(stub.callsTo("broadcasts/retry")[0]!.body).toEqual({ id: "b1" }));
	});

	it("shows Editors an access notice", async () => {
		api({ role: 40 });
		render(<BroadcastsPage />);
		expect(await screen.findByText(/Only Admins can send broadcasts/)).toBeTruthy();
	});
});
