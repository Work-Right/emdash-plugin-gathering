import { PluginRouteError } from "emdash";
import { describe, expect, it } from "vitest";

import { GatheringError } from "../src/errors.js";

const shape = (e: { code: string; message: string; status: number; details?: unknown }) => ({
	code: e.code,
	message: e.message,
	status: e.status,
	details: e.details,
});

describe("GatheringError", () => {
	it("has the same codes and statuses as EmDash's PluginRouteError", () => {
		for (const make of ["badRequest", "conflict"] as const) {
			expect(shape(GatheringError[make]("m", { a: 1 }))).toEqual(shape(PluginRouteError[make]("m", { a: 1 })));
		}
		for (const make of ["unauthorized", "forbidden", "notFound"] as const) {
			expect(shape(GatheringError[make]("m"))).toEqual(shape(PluginRouteError[make]("m")));
		}
		expect(shape(new GatheringError("X", "m", 503))).toEqual(shape(new PluginRouteError("X", "m", 503)));
	});
});
