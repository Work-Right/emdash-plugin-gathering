import type { RouteContext } from "emdash";
import { PluginRouteError } from "emdash";
import type { GenericSchema } from "valibot";

import { GatheringError } from "./errors.js";
import { parseInput } from "./validation.js";

/**
 * A shared handler as a native EmDash route: input is checked before the
 * handler runs, and a `GatheringError` becomes the `PluginRouteError` EmDash
 * turns into an HTTP status. Used instead of the route's `input` option,
 * which only takes zod schemas.
 */
export function nativeRoute<T>(handler: (ctx: RouteContext) => Promise<T>, input?: GenericSchema): (ctx: RouteContext) => Promise<T> {
	return async (ctx) => {
		try {
			return await handler(input ? { ...ctx, input: parseInput(input, ctx.input) } : ctx);
		} catch (error) {
			if (error instanceof GatheringError) throw new PluginRouteError(error.code, error.message, error.status, error.details);
			throw error;
		}
	};
}
