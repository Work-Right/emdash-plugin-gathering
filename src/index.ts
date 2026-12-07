import type { PluginDescriptor } from "emdash";
import { definePlugin } from "emdash";

import { ADMIN_PAGES, ADMIN_WIDGETS } from "./admin-config.js";
import { APPVIEW_HOST } from "./appview.js";
import { adminInputs, createAdminHandlers } from "./routes/admin.js";
import { broadcastInputs, createBroadcastHandlers } from "./routes/broadcasts.js";
import { createSiteHandlers, siteInputs } from "./routes/site.js";
import { createVisitorHandlers, declineInput, registerInput, waitlistJoinInput } from "./routes/visitor.js";
import { DEFAULT_PHOTOS_BINDING, isBindingName } from "./site/bucket.js";
import { PHOTO_MAX_BYTES } from "./site/photos.js";
import { DEFAULT_DM_PDS, parsePdsOrigin, SETTINGS_SCHEMA } from "./settings.js";
import { STORAGE } from "./storage.js";

export const PLUGIN_ID = "gathering";
export const VERSION = "0.5.0";
/** The npm package name; EmDash imports `createPlugin` and the admin entry by it. Must match package.json. */
export const PACKAGE_NAME = "emdash-plugin-gathering";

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
	/**
	 * Name of the site's private R2 binding for photos (wrangler
	 * `r2_buckets`). Default `SITE_MEDIA`. Options must be serializable, so
	 * the plugin takes the name and looks the binding up per request.
	 */
	photosBinding?: string;
	/**
	 * Accept a site-asserted guest: a caller whose `id` is a DID, passed by the
	 * site's own in-process code (`runtime.handlePluginApiRoute(…, caller)`)
	 * after it verified the DID with its own identity-only atproto OAuth.
	 * Default false: only Atmosphere Login users are recognized. Turn it on only
	 * if every in-process caller you write passes a DID it verified itself.
	 */
	siteGuests?: boolean;
}

function config(options: GatheringPluginOptions) {
	const pds = parsePdsOrigin(options.dmPds ?? DEFAULT_DM_PDS);
	const photosBinding = options.photosBinding ?? DEFAULT_PHOTOS_BINDING;
	if (!isBindingName(photosBinding)) {
		throw new Error(`gathering: photosBinding must be a binding name like SITE_MEDIA, got ${JSON.stringify(photosBinding)}`);
	}
	return { dmPds: pds.origin, photosBinding, allowedHosts: [APPVIEW_HOST, pds.hostname] };
}

/** Editing site content: Editor and up, like buildtreat's DEVELOPER_DIDS. Never registrant data. */
const EDIT_SITE = "content:edit_any";

/** Register in astro.config.mjs: `emdash({ plugins: [gatheringPlugin()] })`. */
export function gatheringPlugin(options: GatheringPluginOptions = {}): PluginDescriptor<GatheringPluginOptions> {
	const { allowedHosts } = config(options);
	return {
		id: PLUGIN_ID,
		version: VERSION,
		entrypoint: PACKAGE_NAME,
		format: "native",
		options,
		capabilities: [...CAPABILITIES],
		allowedHosts,
		storage: STORAGE,
		settingsSchema: SETTINGS_SCHEMA,
		adminEntry: `${PACKAGE_NAME}/admin`,
		adminPages: ADMIN_PAGES,
		adminWidgets: ADMIN_WIDGETS,
	};
}

/**
 * Visitor routes need a signed-in user (`content:read` is Subscriber level),
 * which is what makes `ctx.user` available. Site-content editing needs
 * `content:edit_any` (Editor). Organizer routes omit `permission`, so EmDash
 * requires `plugins:manage` (Admin). `attendees` is the only public route.
 */
export function createPlugin(options: GatheringPluginOptions = {}) {
	const { dmPds, photosBinding, allowedHosts } = config(options);
	const siteGuests = options.siteGuests === true;
	const visitor = createVisitorHandlers({ siteGuests });
	const admin = createAdminHandlers();
	const broadcasts = createBroadcastHandlers({ dmPds });
	const site = createSiteHandlers({ photosBinding, siteGuests });
	return definePlugin({
		id: PLUGIN_ID,
		version: VERSION,
		capabilities: [...CAPABILITIES],
		allowedHosts,
		storage: STORAGE,
		admin: { settingsSchema: SETTINGS_SCHEMA, pages: ADMIN_PAGES, widgets: ADMIN_WIDGETS },
		routes: {
			me: { permission: "content:read", handler: visitor.me },
			register: { permission: "content:read", input: registerInput, handler: visitor.register },
			decline: { permission: "content:read", input: declineInput, handler: visitor.decline },
			"waitlist/join": { permission: "content:read", input: waitlistJoinInput, handler: visitor.waitlistJoin },

			"invites/list": { input: adminInputs.invitesList, handler: admin.invitesList },
			"invites/add": { input: adminInputs.invitesAdd, handler: admin.invitesAdd },
			"invites/remove": { input: adminInputs.invitesRemove, handler: admin.invitesRemove },
			"waitlist/list": { handler: admin.waitlistList },
			"waitlist/promote": { input: adminInputs.waitlistPromote, handler: admin.waitlistPromote },
			"waitlist/remove": { input: adminInputs.waitlistRemove, handler: admin.waitlistRemove },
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

			// Site content. Visitor reads are tier-checked in the plugin (spec §6).
			sections: { permission: "content:read", handler: site.sections },
			"photos/file": { permission: "content:read", input: siteInputs.photosFile, response: "raw", handler: site.photosFile },
			"sections/list": { permission: EDIT_SITE, handler: site.sectionsList },
			"sections/save": { permission: EDIT_SITE, input: siteInputs.sectionsSave, handler: site.sectionsSave },
			"sections/move": { permission: EDIT_SITE, input: siteInputs.sectionsMove, handler: site.sectionsMove },
			"sections/delete": { permission: EDIT_SITE, input: siteInputs.sectionsDelete, handler: site.sectionsDelete },
			"photos/upload": {
				permission: EDIT_SITE,
				request: { body: "bytes", maxBytes: PHOTO_MAX_BYTES },
				handler: site.photosUpload,
			},
			"photos/alt": { permission: EDIT_SITE, input: siteInputs.photosAlt, handler: site.photosAlt },
			"photos/move": { permission: EDIT_SITE, input: siteInputs.photosMove, handler: site.photosMove },
			"photos/delete": { permission: EDIT_SITE, input: siteInputs.photosDelete, handler: site.photosDelete },
			"featured/list": { handler: site.featuredList },
			"featured/set": { input: siteInputs.featuredSet, handler: site.featuredSet },
			"featured/move": { input: siteInputs.featuredMove, handler: site.featuredMove },
			// The one public route: who's coming is public at every tier. It returns
			// only curated, still-confirmed cards with appview-verified profiles.
			attendees: { public: true, cacheControl: "public, max-age=60", handler: site.attendees },
		},
	});
}

export default createPlugin;
