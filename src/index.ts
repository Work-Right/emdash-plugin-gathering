import type { PluginDescriptor } from "emdash";
import { definePlugin } from "emdash";

import { ADMIN_PAGES, ADMIN_WIDGETS } from "./admin-config.js";
import { APPVIEW_HOST } from "./appview.js";
import { nativeRoute } from "./native.js";
import { adminInputs, createAdminHandlers } from "./routes/admin.js";
import { broadcastInputs, createBroadcastHandlers } from "./routes/broadcasts.js";
import { createSiteHandlers, siteInputs } from "./routes/site.js";
import { createVisitorHandlers, declineInput, registerInput, waitlistJoinInput } from "./routes/visitor.js";
import { bucketFromEnv, DEFAULT_PHOTOS_BINDING, isBindingName } from "./site/r2-bucket.js";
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
 * Every handler goes through `nativeRoute`, which checks its input.
 */
export function createPlugin(options: GatheringPluginOptions = {}) {
	const { dmPds, photosBinding, allowedHosts } = config(options);
	const siteGuests = options.siteGuests === true;
	const visitor = createVisitorHandlers({ siteGuests });
	const admin = createAdminHandlers();
	const broadcasts = createBroadcastHandlers({ dmPds });
	const site = createSiteHandlers({ bucket: () => bucketFromEnv(photosBinding), siteGuests });
	return definePlugin({
		id: PLUGIN_ID,
		version: VERSION,
		capabilities: [...CAPABILITIES],
		allowedHosts,
		storage: STORAGE,
		admin: { settingsSchema: SETTINGS_SCHEMA, pages: ADMIN_PAGES, widgets: ADMIN_WIDGETS },
		routes: {
			me: { permission: "content:read", handler: nativeRoute(visitor.me) },
			register: { permission: "content:read", handler: nativeRoute(visitor.register, registerInput) },
			decline: { permission: "content:read", handler: nativeRoute(visitor.decline, declineInput) },
			"waitlist/join": { permission: "content:read", handler: nativeRoute(visitor.waitlistJoin, waitlistJoinInput) },

			"invites/list": { handler: nativeRoute(admin.invitesList, adminInputs.invitesList) },
			"invites/add": { handler: nativeRoute(admin.invitesAdd, adminInputs.invitesAdd) },
			"invites/remove": { handler: nativeRoute(admin.invitesRemove, adminInputs.invitesRemove) },
			"waitlist/list": { handler: nativeRoute(admin.waitlistList) },
			"waitlist/promote": { handler: nativeRoute(admin.waitlistPromote, adminInputs.waitlistPromote) },
			"waitlist/remove": { handler: nativeRoute(admin.waitlistRemove, adminInputs.waitlistRemove) },
			"forms/list": { handler: nativeRoute(admin.formsList) },
			"forms/get": { handler: nativeRoute(admin.formsGet, adminInputs.formsGet) },
			"forms/save": { handler: nativeRoute(admin.formsSave, adminInputs.formsSave) },
			"forms/activate": { handler: nativeRoute(admin.formsActivate, adminInputs.formsActivate) },
			"registrations/list": { handler: nativeRoute(admin.registrationsList, adminInputs.registrationsList) },
			"registrations/edit": { handler: nativeRoute(admin.registrationsEdit, adminInputs.registrationsEdit) },
			// "raw": return the pluginResponse as-is (CSV), not wrapped in { success, data }.
			"registrations/export": {
				response: "raw",
				handler: nativeRoute(admin.registrationsExport, adminInputs.registrationsExport),
			},
			import: { handler: nativeRoute(admin.importData, adminInputs.importData) },

			"broadcasts/audiences": { handler: nativeRoute(broadcasts.audiences) },
			"broadcasts/list": { handler: nativeRoute(broadcasts.list) },
			"broadcasts/get": { handler: nativeRoute(broadcasts.get, broadcastInputs.get) },
			"broadcasts/test": { handler: nativeRoute(broadcasts.test, broadcastInputs.test) },
			"broadcasts/send": { handler: nativeRoute(broadcasts.send, broadcastInputs.send) },
			"broadcasts/retry": { handler: nativeRoute(broadcasts.retry, broadcastInputs.retry) },

			// Site content. Visitor reads are tier-checked in the plugin (spec §6).
			sections: { permission: "content:read", handler: nativeRoute(site.sections) },
			"photos/file": { permission: "content:read", response: "raw", handler: nativeRoute(site.photosFile, siteInputs.photosFile) },
			"sections/list": { permission: EDIT_SITE, handler: nativeRoute(site.sectionsList) },
			"sections/save": { permission: EDIT_SITE, handler: nativeRoute(site.sectionsSave, siteInputs.sectionsSave) },
			"sections/move": { permission: EDIT_SITE, handler: nativeRoute(site.sectionsMove, siteInputs.sectionsMove) },
			"sections/delete": { permission: EDIT_SITE, handler: nativeRoute(site.sectionsDelete, siteInputs.sectionsDelete) },
			"photos/upload": {
				permission: EDIT_SITE,
				request: { body: "bytes", maxBytes: PHOTO_MAX_BYTES },
				handler: nativeRoute(site.photosUpload),
			},
			"photos/alt": { permission: EDIT_SITE, handler: nativeRoute(site.photosAlt, siteInputs.photosAlt) },
			"photos/move": { permission: EDIT_SITE, handler: nativeRoute(site.photosMove, siteInputs.photosMove) },
			"photos/delete": { permission: EDIT_SITE, handler: nativeRoute(site.photosDelete, siteInputs.photosDelete) },
			"featured/list": { handler: nativeRoute(site.featuredList) },
			"featured/set": { handler: nativeRoute(site.featuredSet, siteInputs.featuredSet) },
			"featured/move": { handler: nativeRoute(site.featuredMove, siteInputs.featuredMove) },
			// The one public route: who's coming is public at every tier. It returns
			// only curated, still-confirmed cards with appview-verified profiles.
			attendees: { public: true, cacheControl: "public, max-age=60", handler: nativeRoute(site.attendees) },
		},
	});
}

export default createPlugin;
