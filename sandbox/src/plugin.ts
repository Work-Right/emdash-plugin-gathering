import type { SandboxedPlugin } from "emdash/plugin";

import { createSiteHandlers } from "../../src/routes/site.js";
import { createVisitorHandlers, declineInput, registerInput, waitlistJoinInput } from "../../src/routes/visitor.js";
import { adminRoute } from "./admin/route.js";
import { type BroadcastContext, HOOK_TIMEOUT_MS, runBatch } from "./broadcasts.js";
import { sandboxRoute, sandboxStorage } from "./route.js";

const GUEST = "content:read";
type Options = { siteGuests: boolean };
/** Photo storage arrives with the photo step; no route here reads photo bytes. */
const site = (o: Options) => createSiteHandlers({ ...o, bucket: async () => null });

/** The registry build: the npm plugin's guest routes and Block Kit admin pages, run by EmDash's sandbox. */
const plugin: SandboxedPlugin = {
	hooks: {
		// Broadcast batches are the only scheduled work so far.
		cron: {
			timeout: HOOK_TIMEOUT_MS,
			handler: (event, ctx) => runBatch({ ...ctx, storage: sandboxStorage(ctx.storage) } as unknown as BroadcastContext, event.data),
		},
	},
	routes: {
		me: { permission: GUEST, handler: sandboxRoute((o) => createVisitorHandlers(o).me) },
		register: { permission: GUEST, handler: sandboxRoute((o) => createVisitorHandlers(o).register, { input: registerInput }) },
		decline: { permission: GUEST, handler: sandboxRoute((o) => createVisitorHandlers(o).decline, { input: declineInput }) },
		"waitlist/join": { permission: GUEST, handler: sandboxRoute((o) => createVisitorHandlers(o).waitlistJoin, { input: waitlistJoinInput }) },
		sections: { permission: GUEST, handler: sandboxRoute((o) => site(o).sections) },
		attendees: { public: true, cacheControl: "public, max-age=60", handler: sandboxRoute((o) => site(o).attendees, { public: true }) },
		// Editors get in here for the invite-only content page to come. adminRoute checks the role each page needs.
		admin: { permission: "content:edit_any", handler: adminRoute },
	},
};

export default plugin;
