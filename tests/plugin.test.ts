import { describe, expect, it } from "vitest";

import createPlugin, { gatheringPlugin, PLUGIN_ID } from "../src/index.js";

describe("plugin wiring", () => {
	it("describes the plugin for astro.config", () => {
		expect(gatheringPlugin()).toMatchObject({
			id: PLUGIN_ID,
			entrypoint: "@work-right/emdash-plugin-gathering",
			capabilities: ["network:request", "email:send"],
			allowedHosts: ["public.api.bsky.app", "bsky.social"],
			settingsSchema: {
				dmHandle: expect.objectContaining({ type: "string" }),
				dmAppPassword: expect.objectContaining({ type: "secret" }),
			},
		});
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

	it("declares the settings schema on the plugin's admin", () => {
		const plugin = createPlugin() as unknown as { admin: { settingsSchema: Record<string, { type: string }> } };
		expect(plugin.admin.settingsSchema.dmAppPassword!.type).toBe("secret");
	});

	it("registers every route; visitor routes need content:read, organizer routes keep the admin default", () => {
		const plugin = createPlugin() as unknown as {
			id: string;
			routes: Record<string, { permission?: string; public?: boolean; response?: string }>;
		};
		expect(plugin.id).toBe(PLUGIN_ID);
		const visitorRoutes = ["me", "register", "decline"];
		const adminRoutes = [
			"invites/list",
			"invites/add",
			"invites/remove",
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
		];
		expect(Object.keys(plugin.routes).sort()).toEqual([...visitorRoutes, ...adminRoutes].sort());
		for (const r of visitorRoutes) expect(plugin.routes[r]!.permission).toBe("content:read");
		for (const r of adminRoutes) expect(plugin.routes[r]!.permission).toBeUndefined();
		for (const r of Object.values(plugin.routes)) expect(r.public).toBeFalsy();
		expect(plugin.routes["registrations/export"]!.response).toBe("raw");
	});
});
