import type { PluginContext, SandboxedRouteContext } from "emdash/plugin";
import type { RouteContext } from "emdash";
import { describe, expect, it, vi } from "vitest";

import { GatheringError } from "../../src/errors.js";
import { maxText, object } from "../../src/validation.js";
import { sandboxRoute, sandboxStorage } from "../src/route.js";

const USER = { id: "u1", email: "a@example.com", name: null, role: 10, createdAt: "t" };

function setup(opts: { setting?: unknown; input?: unknown } = {}) {
	const error = vi.fn();
	const get = vi.fn(async () => opts.setting ?? null);
	const ctx = { storage: {}, kv: {}, settings: { get }, log: { error } } as unknown as PluginContext;
	const route = { input: opts.input, request: { url: "https://x.test/", method: "POST", headers: {} }, user: USER } as unknown as SandboxedRouteContext;
	return { ctx, route, error, get };
}

describe("sandboxRoute", () => {
	it("wraps an answer", async () => {
		const { ctx, route } = setup();
		expect(await sandboxRoute(() => async () => ({ a: 1 }))(route, ctx)).toEqual({ ok: true, data: { a: 1 } });
	});

	it("returns a refusal with its code, status, message and details", async () => {
		const { ctx, route } = setup();
		const refuse = (e: Error) => sandboxRoute(() => async () => Promise.reject(e))(route, ctx);
		expect(await refuse(GatheringError.conflict("Taken.", { slug: "a" }))).toEqual({
			ok: false,
			error: { code: "CONFLICT", status: 409, message: "Taken.", details: { slug: "a" } },
		});
		expect(await refuse(GatheringError.forbidden("No."))).toEqual({ ok: false, error: { code: "FORBIDDEN", status: 403, message: "No." } });
	});

	it("refuses bad input before the handler runs", async () => {
		const handler = vi.fn();
		const { ctx, route } = setup({ input: { email: 7 } });
		const res = await sandboxRoute(() => handler, { input: object({ email: maxText(10) }) })(route, ctx);
		expect(res).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR", status: 400 } });
		expect(handler).not.toHaveBeenCalled();
	});

	it("logs an unexpected error and doesn't repeat it to the caller", async () => {
		const { ctx, route, error } = setup();
		const boom = async () => Promise.reject(new Error("secret detail"));
		const res = await sandboxRoute(() => boom)(route, ctx);
		expect(res).toMatchObject({ ok: false, error: { code: "INTERNAL", status: 500 } });
		expect(JSON.stringify(res)).not.toContain("secret");
		expect(JSON.stringify(error.mock.calls)).toContain("secret detail");
		// Public answers are cached, so a failure there is thrown instead.
		await expect(sandboxRoute(() => boom, { public: true })(route, ctx)).rejects.toThrow(/^Something went wrong/);
		const refuse = async () => Promise.reject(GatheringError.notFound("No."));
		await expect(sandboxRoute(() => refuse, { public: true })(route, ctx)).rejects.toThrow(/^Something went wrong/);
	});

	it("answers a raw route's errors with a status, and logs only the unexpected ones", async () => {
		const { ctx, route, error } = setup();
		const fail = (e: Error) => sandboxRoute(() => async () => Promise.reject(e), { raw: true })(route, ctx);
		expect(await fail(GatheringError.notFound("No photo."))).toMatchObject({ status: 404, body: { value: "No photo." } });
		expect(error).not.toHaveBeenCalled();
		const res = await fail(new Error("secret detail"));
		expect(res).toMatchObject({ status: 500, body: { value: "Something went wrong. Try again." } });
		expect(JSON.stringify(res)).not.toContain("secret");
		expect(error).toHaveBeenCalledTimes(1);
	});

	it("takes the user from the host, never from the request", async () => {
		const { ctx, route } = setup({ input: { user: { id: "evil" }, did: "did:plc:evil", kv: "evil" } });
		const seen = vi.fn(async (_: RouteContext) => null);
		await sandboxRoute(() => seen)(route, ctx);
		expect(seen.mock.calls[0]![0].user).toBe(USER);
		expect(seen.mock.calls[0]![0].kv).toBe(ctx.kv);
	});

	it.each([[true, true], ["true", false], [1, false], [{}, false], [null, false], [false, false]])(
		"siteGuests set to %j counts as %s",
		async (setting, expected) => {
			const { ctx, route } = setup({ setting });
			const pick = vi.fn(() => async () => null);
			await sandboxRoute(pick)(route, ctx);
			expect(pick).toHaveBeenCalledWith({ siteGuests: expected });
		},
	);

	it("doesn't read settings on a public route", async () => {
		const { ctx, route, get } = setup({ setting: true });
		const pick = vi.fn(() => async () => null);
		await sandboxRoute(pick, { public: true })(route, ctx);
		expect(pick).toHaveBeenCalledWith({ siteGuests: false });
		expect(get).not.toHaveBeenCalled();
	});
});

it("reaches the registry's collection names under the shared ones", () => {
	const storage = sandboxStorage({ broadcast_recipients: "rows", invites: "list" } as never) as Record<string, unknown>;
	expect(storage.broadcastRecipients).toBe("rows");
	expect(storage.invites).toBe("list");
});
