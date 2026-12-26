// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ContentPage } from "../../src/admin/content.js";
import { fail, stubApi } from "./harness.js";

const photo = { id: "11111111-1111-4111-8111-111111111111", alt: "", width: 800, height: 600, contentType: "image/png" };
const view = (id: string, title: string, over: Record<string, unknown> = {}) => ({
	id,
	title,
	body: "Day one",
	kind: "section",
	publishedAt: null,
	visibility: "invited",
	position: 1,
	updatedAt: "2026-12-01T00:00:00Z",
	updatedBy: "ed",
	revision: `rev-${id}`,
	photos: [],
	...over,
});

function api(opts: { role?: number; save?: (b: unknown) => unknown } = {}) {
	return stubApi(
		{
			"sections/list": () => ({
				sections: [view("s1", "Schedule", { photos: [photo] }), view("s2", "Draft notes", { visibility: "hidden", position: 2 })],
				updates: [view("u1", "Arrivals", { kind: "update", publishedAt: "2026-12-03" })],
			}),
			"sections/save": opts.save ?? (() => ({ id: "s1", revision: "rev-2" })),
			"sections/move": () => ({ moved: true }),
			"sections/delete": () => ({ deleted: true }),
			"photos/file": () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }),
			"photos/upload": () => ({ id: "p2", width: 10, height: 10, contentType: "image/png" }),
			"photos/alt": () => ({ updated: true }),
			"photos/move": () => ({ moved: true }),
			"photos/delete": () => ({ deleted: true }),
		},
		opts,
	);
}

beforeEach(() => {
	vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:photo"), revokeObjectURL: vi.fn() }));
});

describe("Invite-only content page", () => {
	it("lists sections in page order and updates by date", async () => {
		api();
		render(<ContentPage />);
		const schedule = (await screen.findByText("Schedule")).closest("li")!;
		expect(within(schedule).getByText("Invited guests")).toBeTruthy();
		expect(within(screen.getByText("Draft notes").closest("li")!).getByText("Hidden draft")).toBeTruthy();
		expect(within(screen.getByText("Arrivals").closest("li")!).getByText(/2026-12-03/)).toBeTruthy();
	});

	it("reorders with keyboard-operable buttons", async () => {
		const stub = api();
		render(<ContentPage />);
		await screen.findByText("Schedule");
		expect((screen.getByRole("button", { name: "Move Schedule up" }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "Move Draft notes up" }));
		await waitFor(() => expect(stub.callsTo("sections/move")[0]!.body).toEqual({ id: "s2", direction: "up" }));
	});

	it("edits a section with the revision it read", async () => {
		const stub = api();
		render(<ContentPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit Schedule" }));
		fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Schedule v2" } });
		fireEvent.change(screen.getByLabelText("Who can see this"), { target: { value: "hidden" } });
		fireEvent.click(screen.getByRole("button", { name: "Save section" }));
		await waitFor(() =>
			expect(stub.callsTo("sections/save")[0]!.body).toEqual({ id: "s1", revision: "rev-s1", title: "Schedule v2", body: "Day one", visibility: "hidden", kind: "section", publishedAt: null }),
		);
	});

	it("keeps unsaved edits when a move bumps the section's revision", async () => {
		let moved = false;
		const stub = stubApi({
			"sections/list": () => ({
				sections: [view("s1", "Schedule", { revision: moved ? "rev-moved" : "rev-s1", position: moved ? 2 : 1 }), view("s2", "Draft notes", { position: moved ? 1 : 2 })],
				updates: [],
			}),
			"sections/move": () => ((moved = true), { moved: true }),
			"sections/save": () => ({ id: "s1", revision: "r" }),
			"photos/file": () => new Response(new Uint8Array([1])),
		});
		render(<ContentPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit Schedule" }));
		fireEvent.change(screen.getByLabelText("Body"), { target: { value: "Typed but not saved" } });
		fireEvent.click(screen.getByRole("button", { name: "Move Schedule down" }));
		await waitFor(() => expect(stub.callsTo("sections/list")).toHaveLength(2));
		expect((screen.getByLabelText("Body") as HTMLTextAreaElement).value).toBe("Typed but not saved");
		fireEvent.click(screen.getByRole("button", { name: "Save section" }));
		await waitFor(() => expect(stub.callsTo("sections/save")[0]!.body).toMatchObject({ revision: "rev-moved", body: "Typed but not saved" }));
	});

	it("won't save a section that was deleted elsewhere as a new one", async () => {
		let gone = false;
		const stub = stubApi({
			"sections/list": () => ({ sections: gone ? [view("s2", "Draft notes")] : [view("s1", "Schedule"), view("s2", "Draft notes")], updates: [] }),
			"sections/move": () => ((gone = true), { moved: true }),
			"sections/save": () => ({ id: "x", revision: "r" }),
		});
		render(<ContentPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit Schedule" }));
		fireEvent.click(screen.getByRole("button", { name: "Move Draft notes up" }));
		expect(await screen.findByText(/This section was deleted elsewhere/)).toBeTruthy();
		expect((screen.getByRole("button", { name: "Save section" }) as HTMLButtonElement).disabled).toBe(true);
		expect(stub.callsTo("sections/save")).toHaveLength(0);
	});

	it("defaults a new update's date to today in local time", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 5, 23, 30) });
		api();
		render(<ContentPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Add update" }));
		expect((screen.getByLabelText("Publish date") as HTMLInputElement).value).toBe("2026-12-05");
		vi.useRealTimers();
	});

	it("creates a dated update", async () => {
		const stub = api({ save: () => ({ id: "u2", revision: "r" }) });
		render(<ContentPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Add update" }));
		fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Shuttle times" } });
		fireEvent.change(screen.getByLabelText("Publish date"), { target: { value: "2026-12-04" } });
		fireEvent.click(screen.getByRole("button", { name: "Save update" }));
		await waitFor(() => expect(stub.callsTo("sections/save")[0]!.body).toMatchObject({ id: null, revision: null, kind: "update", publishedAt: "2026-12-04" }));
	});

	it("shows a conflict when the section changed elsewhere", async () => {
		api({ save: () => fail(409, "This section changed since you opened it. Reload first.") });
		render(<ContentPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit Schedule" }));
		fireEvent.click(screen.getByRole("button", { name: "Save section" }));
		expect(await screen.findByText(/changed since you opened it/)).toBeTruthy();
		expect(screen.getByRole("button", { name: "Reload the latest" })).toBeTruthy();
	});

	it("deletes after confirmation", async () => {
		const stub = api();
		vi.stubGlobal("confirm", vi.fn(() => true));
		render(<ContentPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Delete Draft notes" }));
		await waitFor(() => expect(stub.callsTo("sections/delete")[0]!.body).toEqual({ id: "s2" }));
	});

	it("previews photos through the admin fetch helper and saves alt text", async () => {
		const stub = api();
		render(<ContentPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit Schedule" }));
		const img = (await screen.findByAltText("Photo 1 (no alt text yet)")) as HTMLImageElement;
		await waitFor(() => expect(img.getAttribute("src")).toBe("blob:photo"));
		expect(stub.callsTo("photos/file")[0]!.url.searchParams.get("id")).toBe(photo.id);
		expect(screen.getByText(/Hidden on the site until it has alt text/)).toBeTruthy();
		fireEvent.change(screen.getByLabelText("Alt text for photo 1"), { target: { value: "The long table" } });
		fireEvent.click(screen.getByRole("button", { name: "Save alt text for photo 1" }));
		await waitFor(() => expect(stub.callsTo("photos/alt")[0]!.body).toEqual({ id: photo.id, alt: "The long table" }));
	});

	it("checks size and type before uploading, one file per request", async () => {
		const stub = api();
		render(<ContentPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit Schedule" }));
		expect(screen.getByText(/up to 8 MB each/)).toBeTruthy();
		const big = new File([new Uint8Array(8 * 1024 * 1024 + 1)], "huge.jpg", { type: "image/jpeg" });
		const gif = new File([new Uint8Array(10)], "anim.gif", { type: "image/gif" });
		const ok1 = new File([new Uint8Array(10)], "a.png", { type: "image/png" });
		const ok2 = new File([new Uint8Array(10)], "b.webp", { type: "image/webp" });
		fireEvent.change(screen.getByLabelText("Add photos"), { target: { files: [big, gif, ok1, ok2] } });
		expect(await screen.findByText(/huge\.jpg is over 8 MB/)).toBeTruthy();
		expect(screen.getByText(/anim\.gif isn't a JPEG, PNG or WebP/)).toBeTruthy();
		await waitFor(() => expect(stub.callsTo("photos/upload")).toHaveLength(2));
		const upload = stub.callsTo("photos/upload")[0]!;
		expect(upload.url.searchParams.get("sectionId")).toBe("s1");
		expect(upload.body).toBe(ok1);
	});

	it("clears a rejected photo's error once a later photo action works", async () => {
		api();
		render(<ContentPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit Schedule" }));
		const gif = new File([new Uint8Array(10)], "anim.gif", { type: "image/gif" });
		fireEvent.change(screen.getByLabelText("Add photos"), { target: { files: [gif] } });
		expect(await screen.findByText(/anim\.gif isn't a JPEG/)).toBeTruthy();
		fireEvent.change(screen.getByLabelText("Alt text for photo 1"), { target: { value: "The barn at dusk" } });
		fireEvent.click(screen.getByRole("button", { name: "Save alt text for photo 1" }));
		expect(await screen.findByText("Alt text saved.")).toBeTruthy();
		expect(screen.queryByText(/anim\.gif/)).toBeNull();
	});

	it("keeps an upload's errors when another photo is changed while it's still running", async () => {
		const stub = api();
		const real = stub.fetchMock.getMockImplementation()!;
		let finish = () => {};
		const held = new Promise<void>((resolve) => (finish = resolve));
		stub.fetchMock.mockImplementation(async (input, init) => {
			if (String(input).includes("photos/upload")) await held;
			return real(input, init);
		});
		render(<ContentPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit Schedule" }));
		const gif = new File([new Uint8Array(10)], "anim.gif", { type: "image/gif" });
		const png = new File([new Uint8Array(10)], "a.png", { type: "image/png" });
		fireEvent.change(screen.getByLabelText("Add photos"), { target: { files: [gif, png] } });
		expect(await screen.findByText("Uploading 1 of 1…")).toBeTruthy();
		fireEvent.change(screen.getByLabelText("Alt text for photo 1"), { target: { value: "The barn at dusk" } });
		fireEvent.click(screen.getByRole("button", { name: "Save alt text for photo 1" }));
		await waitFor(() => expect(stub.callsTo("photos/alt")).toHaveLength(1));
		await new Promise((r) => setTimeout(r, 30));
		expect(screen.getByText(/anim\.gif isn't a JPEG/)).toBeTruthy();
		finish();
		expect(await screen.findByText(/Added 1 photo\./)).toBeTruthy();
		expect(screen.getByText(/anim\.gif isn't a JPEG/)).toBeTruthy();
	});

	it("shows people below Editor an access notice", async () => {
		api({ role: 30 });
		render(<ContentPage />);
		expect(await screen.findByText(/Only Editors and Admins can edit invite-only content/)).toBeTruthy();
	});
});
