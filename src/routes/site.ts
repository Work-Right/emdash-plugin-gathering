import type { RouteContext, StorageCollection } from "emdash";
import { pluginResponse } from "emdash/plugin";
import * as v from "valibot";

import { type AppviewProfile, profilesFor, verifiedHandleFor } from "../appview.js";
import { GatheringError } from "../errors.js";
import { didFromUser, EDITOR_ROLE, type Tier } from "../identity.js";
import { matchInvite } from "../invites.js";
import type { PhotoBucket } from "../site/bucket.js";
import {
	BLURB_MAX,
	consoleAttendees,
	hydrateAttendees,
	moveFeatured,
	setFeatured,
	shownAttendees,
} from "../site/featured.js";
import {
	addPhoto,
	deletePhoto,
	deleteSection,
	movePhoto,
	type PhotoRow,
	photoForViewer,
	photosFor,
	preparePhoto,
	setPhotoAlt,
} from "../site/photos.js";
import { getSection, listSections, listUpdates, moveSection, saveSection, type SectionRow, validateSection } from "../site/sections.js";
import { canSee, canSeePhoto, pageTier } from "../site/tier.js";
import { addTombstones } from "../site/tombstones.js";
import type { Featured, Invite, Photo, Registration, Section } from "../storage.js";
import { maxText, object, parseInput, text } from "../validation.js";

const id = text(1, 100);
const did = text(1, 400);
const direction = v.picklist(["up", "down"]);
const PHOTO_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Inputs for the site routes, checked before each handler runs. */
export const siteInputs = {
	photosFile: object({ id: maxText(100) }),
	sectionsSave: object({
		id: v.nullable(id),
		revision: v.nullable(maxText(100)),
		title: v.unknown(),
		body: v.unknown(),
		visibility: v.unknown(),
		kind: v.optional(v.unknown()),
		publishedAt: v.optional(v.unknown()),
	}),
	sectionsMove: object({ id, direction }),
	sectionsDelete: object({ id }),
	photosAlt: object({ id, alt: maxText(2000) }),
	photosMove: object({ id, direction }),
	photosDelete: object({ id }),
	featuredSet: object({ did, shown: v.optional(v.boolean()), blurb: v.optional(maxText(2000)) }),
	featuredMove: object({ did, direction }),
};

function collections(ctx: RouteContext) {
	return {
		invites: ctx.storage.invites as StorageCollection<Invite>,
		registrations: ctx.storage.registrations as StorageCollection<Registration>,
		sections: ctx.storage.sections as StorageCollection<Section>,
		photos: ctx.storage.photos as StorageCollection<Photo>,
		featured: ctx.storage.featured as StorageCollection<Featured>,
	};
}

/**
 * Who is looking, for site content. Editors and Admins are the organizer
 * tier (buildtreat's ORGANIZER_DIDS and DEVELOPER_DIDS). Anyone else is
 * invited when they hold an invite or a late pass, matched by DID or the
 * appview-verified handle. Fails closed: no DID, or any lookup error,
 * means public.
 */
async function siteTier(ctx: RouteContext, siteGuests: boolean): Promise<Tier> {
	const role = ctx.user?.role ?? null;
	if (role !== null && role >= EDITOR_ROLE) return "organizer";
	const did = didFromUser(ctx.user, { siteGuests });
	if (!did) return "public";
	try {
		const { invites } = collections(ctx);
		// By DID first: invites are pinned to the DID once someone signs in, so
		// most guests are matched without an appview call (photo pages make many requests).
		const byDid = { did, verifiedHandle: null };
		if ((await matchInvite(invites, "allow", byDid)) || (await matchInvite(invites, "latePass", byDid))) return "invited";
		const who = { did, verifiedHandle: await verifiedHandleFor(ctx.http, did) };
		if (!who.verifiedHandle) return "public";
		if (await matchInvite(invites, "allow", who)) return "invited";
		if (await matchInvite(invites, "latePass", who)) return "invited";
	} catch (error) {
		ctx.log.warn("site tier lookup failed; treating as public", { error: String(error) });
	}
	return "public";
}

const photoView = ({ id, photo }: PhotoRow) => ({
	id,
	alt: photo.alt,
	width: photo.width,
	height: photo.height,
	contentType: photo.contentType,
});

const sectionView = ({ id, section }: SectionRow) => ({
	id,
	title: section.title,
	body: section.body,
	kind: section.kind,
	publishedAt: section.publishedAt,
});

/**
 * `attendees` is public and unauthenticated. Only the appview profiles are
 * cached (plugin KV), so a hit doesn't call the appview every time; who is
 * shown and still confirmed is read from storage on every request, so the
 * plugin's answer reflects a decline or curation change at once. The route
 * also sends `public, max-age=60`, so a browser or edge cache may show the
 * previous list for up to a minute. Profile changes show up within the TTL.
 */
const PROFILES_CACHE_KEY = "cache:attendee-profiles";
const ATTENDEES_CACHE_MS = 5 * 60 * 1000;
const MISS_CACHE_MS = 60 * 1000;

interface ProfilesCache {
	at: number;
	profiles: Record<string, AppviewProfile>;
	/** DID → when the appview last had no verified profile for it. */
	misses: Record<string, number>;
}
const ATTENDEES_MAX = 200;

const notFound = () => pluginResponse({ status: 404, body: { kind: "text", value: "Not found" } });

/**
 * `bucket` resolves the private photo bucket per request, or null when the
 * site hasn't set one up. `now` is injectable for tests.
 */
interface SiteOptions {
	now?: () => Date;
	bucket: (ctx: RouteContext) => Promise<PhotoBucket | null>;
	siteGuests?: boolean;
}
const clock = (opts: SiteOptions) => () => (opts.now ?? (() => new Date()))().toISOString();

/** What the site calls for its visitors. Apart from the rest because it's all the sandboxed build uses: its admin pages call the shared modules. */
export function createSiteVisitorHandlers(opts: SiteOptions) {
	const now = clock(opts);
	const siteGuests = opts.siteGuests ?? false;

	return {
		/** Visitor: the invited view of the site. Public visitors get nothing (the public site is EmDash content). */
		async sections(ctx: RouteContext) {
			const tier = pageTier(await siteTier(ctx, siteGuests));
			if (tier === "public") return { tier, sections: [], updates: [] };
			const c = collections(ctx);
			const sections = (await listSections(c.sections)).filter((s) => canSee(tier, s.section.visibility));
			const updates = (await listUpdates(c.sections)).filter((s) => canSee(tier, s.section.visibility));
			const photos = await photosFor(c.photos, sections.map((s) => s.id));
			return {
				tier,
				sections: sections.map((s) => ({
					...sectionView(s),
					photos: (photos.get(s.id) ?? [])
						.filter((p) => canSeePhoto(tier, s.section.visibility, p.photo))
						.map(photoView),
				})),
				updates: updates.map(sectionView),
			};
		},

		/**
		 * Visitor: one photo's bytes, if the viewer may see it. Anything else
		 * is the same 404 as a photo that doesn't exist. Private route: a
		 * browser can't call it from <img src> (EmDash wants
		 * `X-EmDash-Request: 1`), so the site proxies it server-side through
		 * `locals.emdash.handlePluginApiRoute` and sets its own cache header.
		 */
		async photosFile(ctx: RouteContext) {
			const input = parseInput(siteInputs.photosFile, ctx.input ?? {});
			if (!PHOTO_ID_RE.test(input.id)) return notFound();
			// Visibility first: a photo the viewer can't see is a 404 in every state.
			const photo = await photoForViewer(collections(ctx), input.id, await siteTier(ctx, siteGuests));
			if (!photo) return notFound();
			const bucket = await opts.bucket(ctx);
			if (!bucket) return pluginResponse({ status: 503, body: { kind: "text", value: "Photo storage isn't set up yet." } });
			const object = await bucket.get(input.id);
			if (!object) return notFound();
			return pluginResponse({
				headers: {
					"content-type": photo.contentType,
					// EmDash replaces this with `private, no-store` on private routes today.
					"cache-control": "private, max-age=300",
					"x-content-type-options": "nosniff",
				},
				body: { kind: "bytes", value: new Uint8Array(await object.arrayBuffer()) },
			});
		},

		/**
		 * Public: who's coming. Only curated, still-confirmed people with an
		 * appview-verified profile, and only their profile and blurb.
		 */
		async attendees(ctx: RouteContext) {
			const rows = (await shownAttendees(collections(ctx))).slice(0, ATTENDEES_MAX);
			const at = Date.parse(now());
			const age = (t: number) => at - t;
			const cached = await ctx.kv.get<ProfilesCache>(PROFILES_CACHE_KEY);
			const fresh = cached && age(cached.at) >= 0 && age(cached.at) < ATTENDEES_CACHE_MS ? cached : null;
			const profiles = { ...(fresh?.profiles ?? {}) };
			// Misses (no verified handle, or the appview was down) are remembered briefly,
			// so anonymous traffic can't make every request call the appview.
			const misses = Object.fromEntries(
				Object.entries(fresh?.misses ?? {}).filter(([, t]) => age(t) >= 0 && age(t) < MISS_CACHE_MS),
			);
			const lookup = rows.map((r) => r.did).filter((d) => !(d in profiles) && !(d in misses));
			if (lookup.length) {
				const found = await profilesFor(ctx.http, lookup);
				Object.assign(profiles, found);
				for (const d of lookup) if (!(d in found)) misses[d] = at;
				await ctx.kv.set(PROFILES_CACHE_KEY, { at: fresh?.at ?? at, profiles, misses } satisfies ProfilesCache);
			}
			return { attendees: hydrateAttendees(rows, profiles) };
		},
	};
}

/** Organizers' site content routes. */
export function createSiteOrganizerHandlers(opts: SiteOptions) {
	const now = clock(opts);

	async function requireBucket(ctx: RouteContext): Promise<PhotoBucket> {
		const bucket = await opts.bucket(ctx);
		if (!bucket) throw new GatheringError("NOT_CONFIGURED", "Photo storage isn't set up yet.", 503);
		return bucket;
	}

	return {
		/** Editor: every section and update, hidden ones included, with revisions and every photo. */
		async sectionsList(ctx: RouteContext) {
			const c = collections(ctx);
			const listed = [...(await listSections(c.sections)), ...(await listUpdates(c.sections))];
			// Data and revision from the same read, so a save can't pair old text with a newer revision.
			const all = (
				await Promise.all(
					listed.map(async ({ id }) => {
						const v = await getSection(c.sections, id);
						return v ? { id, section: v.section, revision: v.revision } : null;
					}),
				)
			).filter((r) => r !== null);
			const photos = await photosFor(c.photos, all.map((s) => s.id));
			const views = all.map((s) => ({
				...sectionView(s),
				visibility: s.section.visibility,
				position: s.section.position,
				updatedAt: s.section.updatedAt,
				updatedBy: s.section.updatedBy,
				revision: s.revision,
				photos: (photos.get(s.id) ?? []).map(photoView),
			}));
			return {
				sections: views.filter((v) => v.kind === "section"),
				updates: views.filter((v) => v.kind === "update"),
			};
		},

		async sectionsSave(ctx: RouteContext) {
			const input = parseInput(siteInputs.sectionsSave, ctx.input);
			// Editing without `kind` keeps what the entry is (and an update's date).
			let raw: Record<string, unknown> = input;
			if (input.id !== null && input.kind === undefined) {
				const current = await getSection(collections(ctx).sections, input.id);
				if (current) {
					raw = {
						...input,
						kind: current.section.kind,
						publishedAt: input.publishedAt ?? current.section.publishedAt,
					};
				}
			}
			const checked = validateSection(raw);
			if (!checked.ok) throw GatheringError.badRequest(checked.error);
			return saveSection(collections(ctx).sections, input.id, checked.value, ctx.user?.id ?? "unknown", now(), input.revision);
		},

		async sectionsMove(ctx: RouteContext) {
			const input = parseInput(siteInputs.sectionsMove, ctx.input);
			return { moved: await moveSection(collections(ctx).sections, input.id, input.direction, now()) };
		},

		/** Photos (rows and objects) first, then the section. */
		async sectionsDelete(ctx: RouteContext) {
			const input = parseInput(siteInputs.sectionsDelete, ctx.input);
			const c = collections(ctx);
			const photoIds = ((await photosFor(c.photos, [input.id])).get(input.id) ?? []).map((p) => p.id);
			// Tombstones first, so re-running the buildtreat import can't bring these back
			// even if the delete half-succeeds.
			if (await c.sections.exists(input.id)) await addTombstones(ctx.kv, [input.id, ...photoIds]);
			const result = await deleteSection(c, await opts.bucket(ctx), input.id);
			if (result === "has-photos") {
				throw new GatheringError("NOT_CONFIGURED", "Photo storage is unavailable, so a section with photos can't be deleted yet.", 503);
			}
			if (!result) throw GatheringError.notFound("Section not found.");
			return { deleted: true };
		},

		/**
		 * Editor: one photo per request, as the raw request body (EmDash caps
		 * route bodies at 8 MiB), into `?sectionId=`. Stored stripped.
		 */
		async photosUpload(ctx: RouteContext) {
			const sectionId = new URL(ctx.request.url).searchParams.get("sectionId");
			if (!sectionId) throw GatheringError.badRequest("Say which section the photo is for (?sectionId=).");
			if (!(ctx.input instanceof Uint8Array)) throw GatheringError.badRequest("Send the photo as the request body.");
			const bucket = await requireBucket(ctx);
			const prepared = preparePhoto(ctx.input);
			if (!prepared.ok) throw GatheringError.badRequest(prepared.error);
			const photoId = await addPhoto(collections(ctx), bucket, sectionId, prepared, now());
			return { id: photoId, width: prepared.width, height: prepared.height, contentType: prepared.contentType };
		},

		async photosAlt(ctx: RouteContext) {
			const input = parseInput(siteInputs.photosAlt, ctx.input);
			if (!(await setPhotoAlt(collections(ctx).photos, input.id, input.alt))) throw GatheringError.notFound("Photo not found.");
			return { updated: true };
		},

		async photosMove(ctx: RouteContext) {
			const input = parseInput(siteInputs.photosMove, ctx.input);
			return { moved: await movePhoto(collections(ctx).photos, input.id, input.direction) };
		},

		async photosDelete(ctx: RouteContext) {
			const input = parseInput(siteInputs.photosDelete, ctx.input);
			const bucket = await requireBucket(ctx);
			const photos = collections(ctx).photos;
			if (await photos.exists(input.id)) await addTombstones(ctx.kv, [input.id]);
			if (!(await deletePhoto(photos, bucket, input.id))) throw GatheringError.notFound("Photo not found.");
			return { deleted: true };
		},

		/** Admin: confirmed registrants (names are registrant data) with their cards. */
		async featuredList(ctx: RouteContext) {
			return { attendees: await consoleAttendees(collections(ctx)), blurbMax: BLURB_MAX };
		},

		async featuredSet(ctx: RouteContext) {
			const input = parseInput(siteInputs.featuredSet, ctx.input);
			const patch = {
				...(input.shown !== undefined ? { shown: input.shown } : {}),
				...(input.blurb !== undefined ? { blurb: input.blurb } : {}),
			};
			const res = await setFeatured(collections(ctx), input.did, patch, now());
			if (!res.ok) throw GatheringError.badRequest(res.error);
			return { card: res.card };
		},

		async featuredMove(ctx: RouteContext) {
			const input = parseInput(siteInputs.featuredMove, ctx.input);
			return { moved: await moveFeatured(collections(ctx), input.did, input.direction) };
		},
	};
}

/** Every site content route. */
export const createSiteHandlers = (opts: SiteOptions) => ({ ...createSiteVisitorHandlers(opts), ...createSiteOrganizerHandlers(opts) });
