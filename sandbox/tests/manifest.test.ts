import { createPluginRuntimeTestHost } from "@emdash-cms/plugin-test";
import { expect, it } from "vitest";

import { STORAGE } from "../../src/storage.js";
import plugin from "../src/plugin.js";
import { collectionName } from "../src/route.js";

it("asks for nothing beyond the appview", async () => {
	const host = await createPluginRuntimeTestHost();
	try {
		expect(host.manifest.capabilities).toEqual(["network:request"]);
		expect(host.manifest.allowedHosts).toEqual(["public.api.bsky.app"]);
		// Same collections and indexes as the npm plugin, under names the registry allows.
		const expected = Object.fromEntries(Object.entries(STORAGE).map(([name, config]) => [collectionName(name), config]));
		expect(host.manifest.storage).toEqual(expected);
	} finally {
		await host.dispose();
	}
});

it("has one public route, and Subscriber access on the rest", () => {
	const routes = Object.entries(plugin.routes ?? {}) as Array<[string, { public?: boolean; permission?: string }]>;
	expect(routes.map(([name]) => name).sort()).toEqual(["attendees", "decline", "me", "register", "sections", "waitlist/join"]);
	expect(routes.filter(([, r]) => r.public).map(([name]) => name)).toEqual(["attendees"]);
	for (const [name, route] of routes) if (!route.public) expect(route.permission, name).toBe("content:read");
});
