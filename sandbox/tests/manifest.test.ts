import { createPluginRuntimeTestHost } from "@emdash-cms/plugin-test";
import { expect, it } from "vitest";

import { DEFAULT_DM_PDS, SETTINGS_SCHEMA } from "../../src/settings.js";
import { STORAGE } from "../../src/storage.js";
import { PAGES } from "../src/admin/route.js";
import plugin from "../src/plugin.js";
import { collectionName } from "../src/route.js";

it("asks for nothing beyond the appview, email, bsky.social and the Media Library", async () => {
	const host = await createPluginRuntimeTestHost();
	try {
		expect(host.manifest.capabilities).toEqual(["media:read", "media:bytes:read", "media:write", "network:request", "email:send"]);
		expect(host.manifest.allowedHosts).toEqual(["public.api.bsky.app", new URL(DEFAULT_DM_PDS).host]);
		// Same collections and indexes as the npm plugin, under names the registry allows.
		const expected = Object.fromEntries(Object.entries(STORAGE).map(([name, config]) => [collectionName(name), config]));
		expect(host.manifest.storage).toEqual({ ...expected, photo_chunks: { indexes: ["photoId"] } });
		expect(host.manifest.admin.settingsSchema).toMatchObject(SETTINGS_SCHEMA);
	} finally {
		await host.dispose();
	}
});

it("has one public route, Subscriber access on guest routes, and Editor access at least on the admin one", () => {
	const routes = Object.entries(plugin.routes ?? {}) as Array<[string, { public?: boolean; permission?: string }]>;
	expect(routes.map(([name]) => name).sort()).toEqual(["admin", "attendees", "decline", "me", "photos/file", "register", "sections", "waitlist/join"]);
	expect(routes.filter(([, r]) => r.public).map(([name]) => name)).toEqual(["attendees"]);
	// Each admin page then checks its own role: see admin.test.ts.
	for (const [name, route] of routes) if (!route.public) expect(route.permission, name).toBe(name === "admin" ? "content:edit_any" : "content:read");
});

it("declares every admin page and widget it answers for, and no others", async () => {
	const host = await createPluginRuntimeTestHost();
	try {
		const { pages = [], widgets = [] } = host.manifest.admin;
		expect([...pages.map((p) => p.path), ...widgets.map((w) => `widget:${w.id}`)].sort()).toEqual(Object.keys(PAGES).sort());
	} finally {
		await host.dispose();
	}
});
