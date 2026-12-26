import type { RouteContext } from "emdash";
import { type PluginContext, type PluginResponse, pluginResponse, type SandboxedRouteContext } from "emdash/plugin";
import type { GenericSchema } from "valibot";

import { GatheringError } from "../../src/errors.js";
import { STORAGE } from "../../src/storage.js";
import { parseInput } from "../../src/validation.js";

const GENERIC = "Something went wrong. Try again.";

/** The registry allows only lowercase letters, digits and underscores in collection names. */
export const collectionName = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** The one collection the npm plugin doesn't have: photo bytes (photo-store.ts), which it keeps in an R2 bucket. */
export const PHOTO_CHUNKS = "photoChunks";

/** Plugin storage under the names the shared modules use. */
export function sandboxStorage(storage: PluginContext["storage"]): PluginContext["storage"] {
	return Object.fromEntries([...Object.keys(STORAGE), PHOTO_CHUNKS].map((name) => [name, storage[collectionName(name)]])) as PluginContext["storage"];
}

export type SandboxResult<T> =
	| { ok: true; data: T }
	| { ok: false; error: { code: string; status: number; message: string; details?: unknown } };

/**
 * A shared handler as a sandboxed route. Refusals are returned, not thrown:
 * EmDash turns anything a sandboxed route throws into a 400 ROUTE_ERROR.
 * A `raw` route answers with a whole response, so its refusals have a status.
 */
export function sandboxRoute<T>(
	pick: (opts: { siteGuests: boolean }) => (ctx: RouteContext) => Promise<T>,
	opts: { input?: GenericSchema; public?: boolean; raw?: boolean } = {},
) {
	return async (route: SandboxedRouteContext, ctx: PluginContext): Promise<SandboxResult<T> | PluginResponse> => {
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
			const data = await pick({ siteGuests })(merged);
			return opts.raw ? (data as PluginResponse) : { ok: true, data };
		} catch (error) {
			if (opts.raw) {
				const refusal = error instanceof GatheringError ? error : null;
				if (!refusal) ctx.log.error("route failed", { error: String(error) });
				return pluginResponse({ status: refusal?.status ?? 500, body: { kind: "text", value: refusal?.message ?? GENERIC } });
			}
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
