import type { SandboxedPlugin } from "emdash/plugin";

import { createSiteVisitorHandlers } from "../../src/routes/site.js";
import { createVisitorHandlers, declineInput, registerInput, waitlistJoinInput } from "../../src/routes/visitor.js";
import { adminRoute } from "./admin/route.js";
import { type BroadcastContext, HOOK_TIMEOUT_MS, runBatch } from "./broadcasts.js";
import { type ImportContext, retryImport } from "./photo-import.js";
import { type PhotoChunks, photoStore } from "./photo-store.js";
import { PHOTO_CHUNKS, sandboxRoute, sandboxStorage } from "./route.js";

const GUEST = "content:read";
type Options = { siteGuests: boolean };
const site = (o: Options) => createSiteVisitorHandlers({ ...o, bucket: async (ctx) => photoStore(ctx.storage[PHOTO_CHUNKS] as unknown as PhotoChunks) });

/** The registry build: the npm plugin's guest routes and Block Kit admin pages, run by EmDash's sandbox. */
const plugin: SandboxedPlugin = {
	hooks: {
		// Broadcast batches and unfinished photo imports. Each ignores the other's tasks.
		cron: {
			timeout: HOOK_TIMEOUT_MS,
			handler: async (event, ctx) => {
				const shared = { ...ctx, storage: sandboxStorage(ctx.storage) } as unknown as BroadcastContext & ImportContext;
				await runBatch(shared, event.data);
				await retryImport(shared, event.data);
			},
		},
	},
	routes: {
		me: { permission: GUEST, handler: sandboxRoute((o) => createVisitorHandlers(o).me) },
		register: { permission: GUEST, handler: sandboxRoute((o) => createVisitorHandlers(o).register, { input: registerInput }) },
		decline: { permission: GUEST, handler: sandboxRoute((o) => createVisitorHandlers(o).decline, { input: declineInput }) },
		"waitlist/join": { permission: GUEST, handler: sandboxRoute((o) => createVisitorHandlers(o).waitlistJoin, { input: waitlistJoinInput }) },
		sections: { permission: GUEST, handler: sandboxRoute((o) => site(o).sections) },
		"photos/file": { permission: GUEST, response: "raw", handler: sandboxRoute((o) => site(o).photosFile, { raw: true }) },
		attendees: { public: true, cacheControl: "public, max-age=60", handler: sandboxRoute((o) => site(o).attendees, { public: true }) },
		// Editors get in here for the invite-only content page. adminRoute checks the role each page needs.
		admin: { permission: "content:edit_any", handler: adminRoute },
	},
};

export default plugin;
