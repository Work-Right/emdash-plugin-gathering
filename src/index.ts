import type { PluginDescriptor } from "emdash";
import { definePlugin } from "emdash";

import { APPVIEW_HOST } from "./appview.js";
import { adminInputs, createAdminHandlers } from "./routes/admin.js";
import { createVisitorHandlers, declineInput, registerInput } from "./routes/visitor.js";
import { STORAGE } from "./storage.js";

export const PLUGIN_ID = "gathering";
export const VERSION = "0.1.0";

const CAPABILITIES = ["network:request"] as const satisfies PluginDescriptor["capabilities"];
const ALLOWED_HOSTS = [APPVIEW_HOST];

export type GatheringPluginOptions = Record<string, never>;

/** Register in astro.config.mjs: `emdash({ plugins: [gatheringPlugin()] })`. */
export function gatheringPlugin(options: GatheringPluginOptions = {}): PluginDescriptor<GatheringPluginOptions> {
	return {
		id: PLUGIN_ID,
		version: VERSION,
		entrypoint: "@work-right/emdash-plugin-gathering",
		options,
		capabilities: [...CAPABILITIES],
		allowedHosts: ALLOWED_HOSTS,
		storage: STORAGE,
	};
}

/**
 * Visitor routes need a signed-in user (`content:read` is Subscriber level),
 * which is what makes `ctx.user` available. Organizer routes omit
 * `permission`, so EmDash requires `plugins:manage` (Admin).
 */
export function createPlugin() {
	const visitor = createVisitorHandlers();
	const admin = createAdminHandlers();
	return definePlugin({
		id: PLUGIN_ID,
		version: VERSION,
		capabilities: [...CAPABILITIES],
		allowedHosts: ALLOWED_HOSTS,
		storage: STORAGE,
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
		},
	});
}

export default createPlugin;
