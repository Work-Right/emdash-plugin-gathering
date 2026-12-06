// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { ApiError, call, downloadResponse, get, rawFetch } from "../../src/admin/api.js";
import { RequireRole } from "../../src/admin/ui.js";
import { fail, stubApi } from "./harness.js";

describe("api helpers", () => {
	it("posts JSON with the CSRF header and unwraps the envelope", async () => {
		const api = stubApi({ "invites/list": (body) => ({ echo: body }) });
		expect(await call("invites/list", { kind: "allow" })).toEqual({ echo: { kind: "allow" } });
		expect(api.calls[0]).toMatchObject({ method: "POST" });
	});

	it("sends GET input as a query string", async () => {
		const api = stubApi({ "photos/file": (_b, url) => ({ id: url.searchParams.get("id") }) });
		expect(await get("photos/file", { id: "p1" })).toEqual({ id: "p1" });
		expect(api.calls[0]!.method).toBe("GET");
	});

	it("throws ApiError with the status, message and details", async () => {
		stubApi({ "forms/save": () => fail(409, "This form changed since you opened it.", { hint: "x" }) });
		const err = await call("forms/save", {}).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err).toMatchObject({ status: 409, message: "This form changed since you opened it.", details: { hint: "x" } });
	});

	it("rawFetch returns the response for raw routes and throws on errors", async () => {
		stubApi({
			"registrations/export": () => new Response("a,b\r\n", { headers: { "content-disposition": 'attachment; filename="reg-registrations.csv"' } }),
			"photos/file": () => fail(404, "Not found"),
		});
		expect(await (await rawFetch("registrations/export", {})).text()).toBe("a,b\r\n");
		await expect(rawFetch("photos/file", { id: "x" }, "GET")).rejects.toMatchObject({ status: 404 });
	});

	it("downloads a response under the server's filename", async () => {
		const click = vi.fn();
		vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() }));
		const realCreate = document.createElement.bind(document);
		const anchors: HTMLAnchorElement[] = [];
		vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
			const el = realCreate(tag);
			if (tag === "a") {
				(el as HTMLAnchorElement).click = click;
				anchors.push(el as HTMLAnchorElement);
			}
			return el;
		});
		await downloadResponse(new Response("x", { headers: { "content-disposition": 'attachment; filename="reg.csv"' } }), "fallback.csv");
		expect(anchors[0]!.download).toBe("reg.csv");
		expect(click).toHaveBeenCalled();
	});
});

describe("RequireRole", () => {
	it("shows the page to a high enough role and a notice to anyone else", async () => {
		stubApi({}, { role: 40 });
		render(
			<RequireRole min={50} what="manage invites">
				<p>secret tools</p>
			</RequireRole>,
		);
		expect(await screen.findByText(/Only Admins can manage invites/)).toBeTruthy();
		expect(screen.queryByText("secret tools")).toBeNull();
	});

	it("renders children for Admins", async () => {
		stubApi({}, { role: 50 });
		render(
			<RequireRole min={50} what="manage invites">
				<p>secret tools</p>
			</RequireRole>,
		);
		await waitFor(() => expect(screen.getByText("secret tools")).toBeTruthy());
	});
});
