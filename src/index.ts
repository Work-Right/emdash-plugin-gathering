import type { PluginDescriptor } from "emdash";
import { definePlugin } from "emdash";

import { APPVIEW_HOST } from "./appview.js";
import { adminInputs, createAdminHandlers } from "./routes/admin.js";
import { broadcastInputs, createBroadcastHandlers } from "./routes/broadcasts.js";
import { createVisitorHandlers, declineInput, registerInput } from "./routes/visitor.js";
import { DEFAULT_DM_PDS, parsePdsOrigin, SETTINGS_SCHEMA } from "./settings.js";
import { STORAGE } from "./storage.js";

export const PLUGIN_ID = "gathering";
export const VERSION = "0.2.0";

/**
 * - `network:request`: the appview (verified handles) and the DM sender's PDS.
 * - `email:send`: `ctx.email` for email broadcasts, through whichever
 *   email provider the site has selected (e.g. emdash-plugin-comail).
 */
const CAPABILITIES = ["network:request", "email:send"] as const satisfies PluginDescriptor["capabilities"];

export interface GatheringPluginOptions {
	/**
	 * Origin of the PDS hosting the Bluesky DM sender account. Defaults to
	 * https://bsky.social (the entryway, fine for any bsky.social account).
	 * Its host is added to the plugin's allowedHosts.
	 */
	dmPds?: string;
}

function config(options: GatheringPluginOptions) {
	const pds = parsePdsOrigin(options.dmPds ?? DEFAULT_DM_PDS);
	return { dmPds: pds.origin, allowedHosts: [APPVIEW_HOST, pds.hostname] };
}

/** Register in astro.config.mjs: `emdash({ plugins: [gatheringPlugin()] })`. */
export function gatheringPlugin(options: GatheringPluginOptions = {}): PluginDescriptor<GatheringPluginOptions> {
	const { allowedHosts } = config(options);
	return {
		id: PLUGIN_ID,
		version: VERSION,
		entrypoint: "@work-right/emdash-plugin-gathering",
		format: "native",
		options,
		capabilities: [...CAPABILITIES],
		allowedHosts,
		storage: STORAGE,
		settingsSchema: SETTINGS_SCHEMA,
	};
}

/**
 * Visitor routes need a signed-in user (`content:read` is Subscriber level),
 * which is what makes `ctx.user` available. Organizer routes omit
 * `permission`, so EmDash requires `plugins:manage` (Admin).
 */
export function createPlugin(options: GatheringPluginOptions = {}) {
	const { dmPds, allowedHosts } = config(options);
	const visitor = createVisitorHandlers();
	const admin = createAdminHandlers();
	const broadcasts = createBroadcastHandlers({ dmPds });
	return definePlugin({
		id: PLUGIN_ID,
		version: VERSION,
		capabilities: [...CAPABILITIES],
		allowedHosts,
		storage: STORAGE,
		admin: { settingsSchema: SETTINGS_SCHEMA },
		routes: {
			me: { permission: "content:read", handler: visitor.me },
			register: { permission: "content:read", input: registerInput, handler: visitor.register },
			decline: { permission: "content:read", input: declineInput, handler: visitor.decline },

			"invites/list": { input: adminInputs.invitesList, handler: admin.invitesList },
			"invites/add": { input: adminInputs.invitesAdd, handler: admin.invitesAdd },
			"invites/remove": { input: adminInputs.invitesRemove, handler: admin.invitesRemove },
			"forms/list": { handler: admin.formsList },
			"forms/get": { input: adminInputs.formsGet, handler: admin.formsGet },
			"forms/save": { input: adminInputs.formsSave, handler: admin.formsSave },
			"forms/activate": { input: adminInputs.formsActivate, handler: admin.formsActivate },
			"registrations/list": { input: adminInputs.registrationsList, handler: admin.registrationsList },
			"registrations/edit": { input: adminInputs.registrationsEdit, handler: admin.registrationsEdit },
			// "raw": return the pluginResponse as-is (CSV), not wrapped in { success, data }.
			"registrations/export": {
				input: adminInputs.registrationsExport,
				response: "raw",
				handler: admin.registrationsExport,
			},
			import: { input: adminInputs.importData, handler: admin.importData },

			"broadcasts/audiences": { handler: broadcasts.audiences },
			"broadcasts/list": { handler: broadcasts.list },
			"broadcasts/get": { input: broadcastInputs.get, handler: broadcasts.get },
			"broadcasts/test": { input: broadcastInputs.test, handler: broadcasts.test },
			"broadcasts/send": { input: broadcastInputs.send, handler: broadcasts.send },
			"broadcasts/retry": { input: broadcastInputs.retry, handler: broadcasts.retry },
		},
	});
}

export default createPlugin;
