import { createPluginRuntimeTestHost } from "@emdash-cms/plugin-test";
import { expect, it } from "vitest";

import { HOOK_TIMEOUT_MS } from "../src/broadcasts.js";
import { Screen } from "./screen.js";

/**
 * The built plugin with EmDash's own scheduler, storage and settings. The test
 * host captures email; none leaves it.
 */
it("sends a broadcast in batches from EmDash's scheduler, to everyone once", async () => {
	const host = await createPluginRuntimeTestHost();
	try {
		expect(host.manifest.hooks).toContainEqual(expect.objectContaining({ name: "cron", timeout: HOOK_TIMEOUT_MS }));
		const user = await host.fixtures.user({ email: "admin@example.com", role: "admin" });
		const screen = new Screen("/broadcasts", async (body) => {
			const response = await host.actions.routes.request("admin", { method: "POST", headers: { "X-EmDash-Request": "1" }, user, body });
			const json = (await response.json()) as { data?: any };
			expect(response.status, JSON.stringify(json)).toBe(200);
			return json.data;
		});
		const addresses = Array.from({ length: 12 }, (_, i) => `g${i}@example.com`);
		await screen.load();
		await screen.press("New broadcast");
		await screen.submit("review", { audience: "nobody", extras: addresses.join("\n"), subject: "Hi", body: "Hello" });
		await screen.press("Send to 12 people");
		expect(await host.inspect.email()).toEqual([]);

		let batches = 0;
		for (; !screen.text.includes("Finished.") && batches < 10; batches++) {
			// The host's scheduler has its own clock; the plugin's is the real one.
			host.scheduled.setTime(new Date(Date.now() + 5000));
			await host.scheduled.run();
			await screen.press("Refresh");
		}
		expect(batches).toBe(2);
		const sent = await host.inspect.email();
		expect(sent.map((m: any) => m.to ?? m.message?.to)).toEqual(addresses);
		expect(await host.inspect.scheduledTasks()).toEqual([]);
	} finally {
		await host.dispose();
	}
}, 20_000);
