import type { RouteContext } from "emdash";
import { PluginRouteError } from "emdash";
import * as v from "valibot";
import { describe, expect, it, vi } from "vitest";

import { GatheringError } from "../src/errors.js";
import createPlugin from "../src/index.js";
import { nativeRoute } from "../src/native.js";
import { object } from "../src/validation.js";
import { fakeCtx, fakeKv, fakeStorage, visitor } from "./fixtures.js";

const ctx = (input: unknown) => ({ input }) as RouteContext;

describe("nativeRoute", () => {
	it("gives the handler the parsed input and the rest of the context", async () => {
		const handler = vi.fn(async (c: RouteContext) => c.input);
		const route = nativeRoute(handler, object({ id: v.string() }));
		const user = { id: "u" };
		expect(await route({ input: { id: "a", extra: 1 }, user } as never)).toEqual({ id: "a" });
		expect(handler.mock.calls[0]![0]).toMatchObject({ user });
	});
	it("refuses bad input with a PluginRouteError before the handler runs", async () => {
		const handler = vi.fn();
		const refused = nativeRoute(handler, object({ id: v.string() }))(ctx({ id: 1 }));
		await expect(refused).rejects.toBeInstanceOf(PluginRouteError);
		await expect(refused).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400, message: "Invalid request body" });
		expect(handler).not.toHaveBeenCalled();
	});
	it("turns a GatheringError into a PluginRouteError and leaves other errors alone", async () => {
		const conflict = nativeRoute(async () => {
			throw GatheringError.conflict("Taken.", { a: 1 });
		})(ctx(undefined));
		await expect(conflict).rejects.toBeInstanceOf(PluginRouteError);
		await expect(conflict).rejects.toMatchObject({ code: "CONFLICT", status: 409, message: "Taken.", details: { a: 1 } });
		const bug = new TypeError("bug");
		await expect(nativeRoute(async () => { throw bug; })(ctx(undefined))).rejects.toBe(bug);
	});
	it("passes input through untouched when the route has no schema", async () => {
		const bytes = new Uint8Array([1]);
		expect(await nativeRoute(async (c) => c.input)(ctx(bytes))).toBe(bytes);
	});
});

describe("the plugin's routes", () => {
	type Route = { handler: (ctx: never) => Promise<unknown>; input?: unknown };
	const routes = (createPlugin() as unknown as { routes: Record<string, Route> }).routes;

	// Every route that needs input, so none loses its check in the wiring.
	const needInput = [
		"register", "waitlist/join",
		"invites/list", "invites/add", "invites/remove", "waitlist/promote", "waitlist/remove",
		"forms/get", "forms/save", "forms/activate", "registrations/edit", "import",
		"broadcasts/get", "broadcasts/test", "broadcasts/send", "broadcasts/retry",
		"photos/file", "sections/save", "sections/move", "sections/delete",
		"photos/alt", "photos/move", "photos/delete", "featured/set", "featured/move",
	];
	it.each(needInput)("%s answers 400 VALIDATION_ERROR to an empty body", async (name) => {
		const c = fakeCtx({ storage: fakeStorage(), kv: fakeKv(), user: visitor("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", 50), input: {} });
		const res = routes[name]!.handler(c);
		await expect(res).rejects.toBeInstanceOf(PluginRouteError);
		await expect(res).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });
	});
	it("checks input before who is asking, as EmDash does", async () => {
		const c = fakeCtx({ storage: fakeStorage(), kv: fakeKv(), user: null, input: {} });
		await expect(routes.register!.handler(c)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
	});
	it("throws PluginRouteError for the handlers' own refusals", async () => {
		const c = fakeCtx({ storage: fakeStorage(), kv: fakeKv(), user: null });
		await expect(routes.me!.handler(c)).rejects.toBeInstanceOf(PluginRouteError);
	});
});
