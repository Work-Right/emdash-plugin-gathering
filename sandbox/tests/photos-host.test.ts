import { createPluginRuntimeTestHost } from "@emdash-cms/plugin-test";
import { expect, it } from "vitest";

import { preparePhoto } from "../../src/site/photos.js";
import { atprotoEmail } from "../../tests/fixtures.js";
import { pngOfSize, pngWithText } from "../../tests/images.js";
import { Screen } from "./screen.js";

/** The built plugin moving a photo out of EmDash's real Media Library, and serving it to a guest. */
it("imports a photo, deletes the original, and shows the copy to invited guests only", async () => {
	const host = await createPluginRuntimeTestHost();
	try {
		const user = await host.fixtures.user({ email: "editor@example.com", role: "editor" });
		const guest = await host.fixtures.user({ email: atprotoEmail("did:plc:ewvi7nxzyoun6zhxrhs64oiz"), role: "subscriber" });
		const stranger = await host.fixtures.user({ email: atprotoEmail("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"), role: "subscriber" });
		const admin = await host.fixtures.user({ email: "admin@example.com", role: "admin" });
		const deliver = (as: typeof user) => async (body: unknown) => {
			const response = await host.actions.routes.request("admin", { method: "POST", headers: { "X-EmDash-Request": "1" }, user: as, body });
			const json = (await response.json()) as { data?: any };
			expect(response.status, JSON.stringify(json)).toBe(200);
			return json.data;
		};
		await (await new Screen("/invites", deliver(admin)).load()).submit("add", { entries: "did:plc:ewvi7nxzyoun6zhxrhs64oiz" });

		const screen = await new Screen("/content", deliver(user)).load();
		await screen.press("Add section");
		await screen.submit("save", { title: "The house", visibility: "invited" });
		const small = pngWithText(640, 480);
		const big = pngOfSize(8 * 1024 * 1024);
		for (const [name, bytes] of [["room.png", small], ["big.png", big]] as const) {
			const { id } = await host.fixtures.media({ filename: name, mimeType: "image/png", bytes });
			expect(await host.inspect.mediaBytes(id)).not.toBeNull();
			await screen.press("Photos");
			await screen.press("Import a photo");
			await screen.press("Choose");
			expect(screen.text).toContain(`“${name}” will be deleted`);
			await screen.submit("import", { alt: name });
			expect(screen.toast?.message).toBe(`Imported “${name}” and deleted it from the Media Library.`);
			expect((await host.inspect.media(id)).success).toBe(false);
			await screen.press("Back");
		}
		expect(screen.text).not.toContain("hasn't finished");

		const ask = (as: typeof user, id: string) =>
			host.actions.routes.request("photos/file", { url: `https://plugin.test/_emdash/api/plugins/gathering/photos/file?id=${id}`, method: "GET", headers: { "X-EmDash-Request": "1" }, user: as });
		const { data } = (await (await host.actions.routes.request("sections", { method: "POST", headers: { "X-EmDash-Request": "1" }, user: guest, body: {} })).json()) as any;
		const shown = data.data.sections[0].photos;
		expect(shown.map((p: any) => p.alt)).toEqual(["room.png", "big.png"]);
		for (const [i, bytes] of [small, big].entries()) {
			const response = await ask(guest, shown[i].id);
			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toBe("image/png");
			const prepared = preparePhoto(bytes);
			expect(prepared.ok && Buffer.compare(new Uint8Array(await response.arrayBuffer()), prepared.bytes)).toBe(0);
			expect((await ask(stranger, shown[i].id)).status).toBe(404);
		}
	} finally {
		await host.dispose();
	}
}, 30_000);

/** Read back through EmDash's own key listing: this warning is how an organizer learns a private photo is still public. */
it("warns about an unfinished import, and finishes it", async () => {
	const host = await createPluginRuntimeTestHost();
	try {
		const user = await host.fixtures.user({ email: "editor@example.com", role: "editor" });
		const screen = await new Screen("/content", async (body) => {
			const response = await host.actions.routes.request("admin", { method: "POST", headers: { "X-EmDash-Request": "1" }, user, body });
			return ((await response.json()) as { data?: any }).data;
		}).load();
		await screen.press("Add section");
		await screen.submit("save", { title: "The house", visibility: "invited" });
		const { id } = await host.fixtures.media({ filename: "lake.png", mimeType: "image/png", bytes: pngWithText(640, 480) });
		const [section] = await host.inspect.storage.list("sections");
		const record = { phase: "copy", photoId: crypto.randomUUID(), sectionId: section!.id, filename: "lake.png", alt: "The lake", startedAt: "2026-01-01T00:00:00.000Z" };
		await host.fixtures.plugin.kv(`photo-import:${id}`, record);
		await screen.load();
		expect(screen.text).toContain("“lake.png” hasn't finished importing.");
		await screen.press("Try again");
		expect(screen.text).not.toContain("hasn't finished");
		expect((await host.inspect.media(id)).success).toBe(false);
	} finally {
		await host.dispose();
	}
}, 30_000);
