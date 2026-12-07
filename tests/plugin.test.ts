import { describe, expect, it } from "vitest";

import pkg from "../package.json" with { type: "json" };
import createPlugin, { gatheringPlugin, PACKAGE_NAME, PLUGIN_ID, VERSION } from "../src/index.js";

describe("plugin wiring", () => {
	it("describes the plugin for astro.config", () => {
		expect(gatheringPlugin()).toMatchObject({
			id: PLUGIN_ID,
			entrypoint: "emdash-plugin-gathering",
			capabilities: ["network:request", "email:send"],
			allowedHosts: ["public.api.bsky.app", "bsky.social"],
			settingsSchema: {
				dmHandle: expect.objectContaining({ type: "string" }),
				dmAppPassword: expect.objectContaining({ type: "secret" }),
			},
		});
	});

	it("reports the published package's name and version", () => {
		expect(PACKAGE_NAME).toBe(pkg.name);
		expect(VERSION).toBe(pkg.version);
		const descriptor = gatheringPlugin();
		expect(descriptor.entrypoint).toBe(pkg.name);
		expect(descriptor.version).toBe(pkg.version);
		expect(descriptor.adminEntry).toBe(`${pkg.name}/admin`);
		expect(Object.keys(pkg.exports)).toEqual([".", "./admin", "./package.json"]);
	});

	it("allows the configured DM PDS host, and rejects a bad one", () => {
		const descriptor = gatheringPlugin({ dmPds: "https://pds.example.com" });
		expect(descriptor.allowedHosts).toEqual(["public.api.bsky.app", "pds.example.com"]);
		expect(descriptor.options).toEqual({ dmPds: "https://pds.example.com" });
		const plugin = createPlugin({ dmPds: "https://pds.example.com" }) as unknown as { allowedHosts: string[] };
		expect(plugin.allowedHosts).toEqual(["public.api.bsky.app", "pds.example.com"]);
		expect(() => gatheringPlugin({ dmPds: "http://pds.example.com" })).toThrow(/https/);
		expect(() => gatheringPlugin({ dmPds: "nope" })).toThrow(/URL/);
	});

	it("takes the photo bucket's binding name as an option and rejects a bad one", () => {
		expect(gatheringPlugin({ photosBinding: "PRIVATE_PHOTOS" }).options).toEqual({ photosBinding: "PRIVATE_PHOTOS" });
		expect(() => gatheringPlugin({ photosBinding: "not a binding" })).toThrow(/photosBinding/);
		expect(() => createPlugin({ photosBinding: "" })).toThrow(/photosBinding/);
	});

	it("declares the admin pages, grouped, with the widget, on both the descriptor and the plugin", () => {
		const pages = [
			{ path: "/invites", label: "Invites", icon: "users", group: "Gathering" },
			{ path: "/registrations", label: "Registrations", icon: "list", group: "Gathering" },
			{ path: "/form", label: "Registration form", icon: "document", group: "Gathering" },
			{ path: "/broadcasts", label: "Broadcasts", icon: "bell", group: "Gathering" },
			{ path: "/content", label: "Invite-only content", icon: "image", group: "Gathering" },
			{ path: "/whos-coming", label: "Who's coming", icon: "star", group: "Gathering" },
		];
		const widgets = [{ id: "registrations", title: "Registrations", size: "third" }];
		expect(gatheringPlugin()).toMatchObject({
			adminEntry: "emdash-plugin-gathering/admin",
			adminPages: pages,
			adminWidgets: widgets,
		});
		const plugin = createPlugin() as unknown as { admin: { pages: unknown; widgets: unknown } };
		expect(plugin.admin.pages).toEqual(pages);
		expect(plugin.admin.widgets).toEqual(widgets);
	});

	it("declares the settings schema on the plugin's admin", () => {
		const plugin = createPlugin() as unknown as { admin: { settingsSchema: Record<string, { type: string }> } };
		expect(plugin.admin.settingsSchema.dmAppPassword!.type).toBe("secret");
	});

	it("registers every route with the permission it needs; only attendees is public", () => {
		const plugin = createPlugin() as unknown as {
			id: string;
			routes: Record<string, { permission?: string; public?: boolean; response?: string; request?: { body?: string; maxBytes?: number } }>;
		};
		expect(plugin.id).toBe(PLUGIN_ID);
		// Signed-in visitors; the plugin decides the tier itself.
		const visitorRoutes = ["me", "register", "decline", "waitlist/join", "sections", "photos/file"];
		// Editors and up (buildtreat's DEVELOPER_DIDS): site content, never registrant data.
		const editorRoutes = [
			"sections/list",
			"sections/save",
			"sections/move",
			"sections/delete",
			"photos/upload",
			"photos/alt",
			"photos/move",
			"photos/delete",
		];
		// Admin (plugins:manage, EmDash's default): registrant data, including who's-coming curation.
		const adminRoutes = [
			"invites/list",
			"invites/add",
			"invites/remove",
			"waitlist/list",
			"waitlist/promote",
			"waitlist/remove",
			"forms/list",
			"forms/get",
			"forms/save",
			"forms/activate",
			"registrations/list",
			"registrations/edit",
			"registrations/export",
			"import",
			"broadcasts/audiences",
			"broadcasts/list",
			"broadcasts/get",
			"broadcasts/test",
			"broadcasts/send",
			"broadcasts/retry",
			"featured/list",
			"featured/set",
			"featured/move",
		];
		const publicRoutes = ["attendees"];
		expect(Object.keys(plugin.routes).sort()).toEqual([...visitorRoutes, ...editorRoutes, ...adminRoutes, ...publicRoutes].sort());
		for (const r of visitorRoutes) expect(plugin.routes[r]!.permission, r).toBe("content:read");
		for (const r of editorRoutes) expect(plugin.routes[r]!.permission, r).toBe("content:edit_any");
		for (const r of adminRoutes) expect(plugin.routes[r]!.permission, r).toBeUndefined();
		const publicNames = Object.entries(plugin.routes).filter(([, r]) => r.public).map(([n]) => n);
		expect(publicNames).toEqual(publicRoutes);
		expect(plugin.routes["registrations/export"]!.response).toBe("raw");
		expect(plugin.routes["photos/file"]!.response).toBe("raw");
		expect((plugin.routes.attendees as { cacheControl?: string }).cacheControl).toBe("public, max-age=60");
		expect(plugin.routes["photos/upload"]!.request).toEqual({ body: "bytes", maxBytes: 8 * 1024 * 1024 });
	});
});
