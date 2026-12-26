import type { StorageCollection } from "emdash";

import { GatheringError } from "../errors.js";
import type { Tier } from "../identity.js";
import type { Photo, Section } from "../storage.js";
import type { PhotoBucket } from "./bucket.js";
import { imageSize } from "./image-size.js";
import { swapPositions } from "./order.js";
import { stripReason } from "./strip-metadata.js";
import { type PhotoType, sniffPhotoType } from "./photo-types.js";
import { canSeePhoto } from "./tier.js";

/**
 * Private photos (ported from buildtreat's site/photos.ts). Bytes go to the
 * private bucket under the photo id; layout data lives in plugin storage.
 * Every read checks the parent section's visibility, and a photo without
 * alt text is shown to organizers (Editors and up) only.
 */

/** One upload is one request, and EmDash caps a plugin route body at 8 MiB. */
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const ALT_MAX = 300;
const DIMENSION_MAX = 20_000;

export interface PhotoCollections {
	sections: StorageCollection<Section>;
	photos: StorageCollection<Photo>;
}

export type PreparedPhoto = { ok: true; bytes: Uint8Array; contentType: PhotoType; width: number; height: number };

/**
 * Turn uploaded bytes into what gets stored: the format from the file's
 * signature, metadata stripped (EXIF/GPS, XMP, IPTC, comments, text chunks,
 * trailing data), and the size read from the stripped bytes. Nothing the
 * client claims about the file is trusted.
 */
export function preparePhoto(bytes: Uint8Array): PreparedPhoto | { ok: false; error: string } {
	if (bytes.length === 0) return { ok: false, error: "That file is empty." };
	if (bytes.length > PHOTO_MAX_BYTES) return { ok: false, error: "Photos max out at 8 MB." };
	const contentType = sniffPhotoType(bytes);
	if (!contentType) return { ok: false, error: "Photos must be JPEG, PNG or WebP." };
	const stripped = stripReason(bytes, contentType);
	if ("reason" in stripped) {
		return { ok: false, error: stripped.reason === "animated" ? "Animated images aren't supported." : "Couldn't read that photo." };
	}
	const size = imageSize(stripped.bytes, contentType);
	if (!size || size.width > DIMENSION_MAX || size.height > DIMENSION_MAX) {
		return { ok: false, error: "Couldn't read the photo's size." };
	}
	return { ok: true, bytes: stripped.bytes, contentType, width: size.width, height: size.height };
}

async function nextPosition(photos: StorageCollection<Photo>, sectionId: string): Promise<number> {
	const page = await photos.query({ where: { sectionId }, orderBy: { position: "desc" }, limit: 1 });
	return (page.items[0]?.data.position ?? 0) + 1;
}

const NOT_ON_UPDATES = "Updates don't take photos. Add them to a section.";

/**
 * Bytes first, then the row; if the row can't be written, or the section
 * vanished meanwhile, the object is removed.
 */
export async function addPhoto(
	c: PhotoCollections,
	bucket: PhotoBucket,
	sectionId: string,
	photo: PreparedPhoto,
	now: string,
	/** An import's photo: a known id, so trying again adds nothing twice, and `pending` until its original is gone. */
	importing?: { id: string; alt: string },
): Promise<string> {
	const section = await c.sections.get(sectionId);
	if (!section) throw GatheringError.notFound("Section not found.");
	// Updates render in the stream without photos, so they don't take any.
	if (section.kind === "update") throw GatheringError.badRequest(NOT_ON_UPDATES);
	const id = importing?.id ?? crypto.randomUUID();
	await bucket.put(id, photo.bytes, { httpMetadata: { contentType: photo.contentType } });
	try {
		// Never over a row that's there: another try at the same import may have finished.
		await c.photos.compareAndSet(id, null, {
			sectionId,
			alt: capAlt(importing?.alt ?? ""),
			width: photo.width,
			height: photo.height,
			contentType: photo.contentType,
			position: await nextPosition(c.photos, sectionId),
			createdAt: now,
			...(importing ? { pending: true } : {}),
		});
	} catch (error) {
		// Another try at this import may have finished with these bytes, so an import cleans up after itself instead.
		if (!importing) await bucket.delete(id).catch(() => undefined);
		throw error;
	}
	// The section may have been deleted while the bytes uploaded: its delete
	// found no row for this photo. Undo, so nothing is left unreachable. (A
	// delete that runs after this check sees the row and removes both.)
	const still = await c.sections.get(sectionId);
	if (!still) {
		await bucket.delete(id).catch(() => undefined);
		await c.photos.delete(id);
		throw GatheringError.notFound("Section not found.");
	}
	// Turned into an update meanwhile. The import cleans up, because only it knows whether another try finished.
	if (importing && still.kind === "update") throw GatheringError.badRequest(NOT_ON_UPDATES);
	return id;
}

export interface PhotoRow {
	id: string;
	photo: Photo;
}

/** D1 caps bound parameters at about 100, so `in` filters go in batches (EmDash's getMany uses 50). */
const IN_BATCH = 50;

/** Photos per section, in position order. Every requested id gets an entry. */
export async function photosFor(photos: StorageCollection<Photo>, sectionIds: string[]): Promise<Map<string, PhotoRow[]>> {
	const out = new Map<string, PhotoRow[]>(sectionIds.map((id) => [id, []]));
	for (let i = 0; i < sectionIds.length; i += IN_BATCH) {
		const batch = sectionIds.slice(i, i + IN_BATCH);
		let cursor: string | undefined;
		do {
			const page = await photos.query({
				where: { sectionId: { in: batch } },
				orderBy: { position: "asc" },
				limit: 100,
				...(cursor ? { cursor } : {}),
			});
			for (const { id, data } of page.items) out.get(data.sectionId)?.push({ id, photo: data });
			cursor = page.hasMore ? page.cursor : undefined;
		} while (cursor);
	}
	return out;
}

/** Trimmed and at most ALT_MAX characters, counted by code point so an emoji is never split. */
export function capAlt(alt: string): string {
	return Array.from(alt.trim()).slice(0, ALT_MAX).join("");
}

export async function setPhotoAlt(photos: StorageCollection<Photo>, id: string, alt: string): Promise<boolean> {
	const res = await photos.updateIf(id, { where: {}, set: { alt: capAlt(alt) } });
	return res.applied;
}

/** Swap with the neighbour in its section. */
export async function movePhoto(photos: StorageCollection<Photo>, id: string, direction: "up" | "down"): Promise<boolean> {
	const photo = await photos.get(id);
	if (!photo) return false;
	const list = (await photosFor(photos, [photo.sectionId])).get(photo.sectionId) ?? [];
	const i = list.findIndex((p) => p.id === id);
	const j = direction === "up" ? i - 1 : i + 1;
	if (i < 0 || j < 0 || j >= list.length) return false;
	for (const { index, position } of swapPositions(list.map((p) => p.photo.position), i, j)) {
		await photos.updateIf(list[index]!.id, { where: {}, set: { position } });
	}
	return true;
}

/**
 * The object, then the row: if R2 fails, the row is still there to retry
 * by; if the row delete fails, the photo just 404s until deleted again.
 * False when there was no such photo.
 */
export async function deletePhoto(photos: StorageCollection<Photo>, bucket: PhotoBucket, id: string): Promise<boolean> {
	if (!(await photos.exists(id))) return false;
	await bucket.delete(id);
	return photos.delete(id);
}

/**
 * Photos first (rows and objects), then the section. Without a bucket only
 * a section with no photos can go, so no object is ever orphaned.
 */
export async function deleteSection(
	c: PhotoCollections,
	bucket: PhotoBucket | null,
	sectionId: string,
): Promise<boolean | "has-photos"> {
	const photoIds = async () => ((await photosFor(c.photos, [sectionId])).get(sectionId) ?? []).map((p) => p.id);
	// Objects first, so an R2 failure leaves the rows to find them by on retry.
	const removePhotos = async (b: PhotoBucket, ids: string[]) => {
		if (!ids.length) return;
		await b.delete(ids);
		await c.photos.deleteMany(ids);
	};
	const ids = await photoIds();
	if (ids.length && !bucket) return "has-photos";
	if (bucket) await removePhotos(bucket, ids);
	const deleted = await c.sections.delete(sectionId);
	// An upload may have written its row after the read above and checked the
	// section before it was deleted. Sweep again; an upload that writes after
	// this sees the section gone and rolls itself back (addPhoto).
	if (deleted && bucket) await removePhotos(bucket, await photoIds());
	return deleted;
}

/** The photo, if this viewer may see it; null (a 404 to the caller) otherwise. */
export async function photoForViewer(c: PhotoCollections, id: string, tier: Tier): Promise<Photo | null> {
	const photo = await c.photos.get(id);
	if (!photo) return null;
	const section = await c.sections.get(photo.sectionId);
	if (!section || !canSeePhoto(tier, section.visibility, photo)) return null;
	return photo;
}
