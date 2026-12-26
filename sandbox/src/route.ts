import type { RouteContext } from "emdash";
import type { PluginContext, SandboxedRouteContext } from "emdash/plugin";
import type { GenericSchema } from "valibot";

import { GatheringError } from "../../src/errors.js";
import { STORAGE } from "../../src/storage.js";
import { parseInput } from "../../src/validation.js";

const GENERIC = "Something went wrong. Try again.";

/** The registry allows only lowercase letters, digits and underscores in collection names. */
export const collectionName = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Plugin storage under the names the shared modules use. */
export function sandboxStorage(storage: PluginContext["storage"]): PluginContext["storage"] {
	return Object.fromEntries(Object.keys(STORAGE).map((name) => [name, storage[collectionName(name)]])) as PluginContext["storage"];
}

export type SandboxResult<T> =
	| { ok: true; data: T }
	| { ok: false; error: { code: string; status: number; message: string; details?: unknown } };

/**
 * A shared handler as a sandboxed route. Refusals are returned, not thrown:
 * EmDash turns anything a sandboxed route throws into a 400 ROUTE_ERROR.
 */
export function sandboxRoute<T>(
	pick: (opts: { siteGuests: boolean }) => (ctx: RouteContext) => Promise<T>,
	opts: { input?: GenericSchema; public?: boolean } = {},
) {
	return async (route: SandboxedRouteContext, ctx: PluginContext): Promise<SandboxResult<T>> => {
		try {
			// Named fields only: nothing from the request can stand in for the host's `user`.
			const merged = {
				...ctx,
				storage: sandboxStorage(ctx.storage),
				input: opts.input ? parseInput(opts.input, route.input) : route.input,
				request: route.request,
				requestMeta: route.requestMeta,
				user: route.user,
			} as unknown as RouteContext;
			const siteGuests = !opts.public && (await ctx.settings.get<unknown>("siteGuests")) === true;
			return { ok: true, data: await pick({ siteGuests })(merged) };
		} catch (error) {
			// Answers on the public route are cached, errors included, so there everything is thrown.
			if (error instanceof GatheringError && !opts.public) {
				const { code, status, message, details } = error;
				return { ok: false, error: { code, status, message, ...(details === undefined ? {} : { details }) } };
			}
			ctx.log.error("route failed", { error: String(error) });
			if (opts.public) throw new Error(GENERIC);
			return { ok: false, error: { code: "INTERNAL", status: 500, message: GENERIC } };
		}
	};
}
