import type { KVAccess, StorageCollection } from "emdash";
import type { MediaBytes, MediaItem, PaginatedResult, PluginContext } from "emdash/plugin";
import * as v from "valibot";

import { GatheringError } from "../../src/errors.js";
import { addPhoto, PHOTO_MAX_BYTES, preparePhoto } from "../../src/site/photos.js";
import type { Photo, Section } from "../../src/storage.js";
import { integer, object } from "../../src/validation.js";
import { CAPS } from "./caps.js";
import { orientationOf, upright } from "./orientation.js";
import { type PhotoChunks, photoStore } from "./photo-store.js";

/**
 * Photos come from the Media Library, where anyone with a file's link can open
 * it. An import copies the image into plugin storage, then deletes the
 * original. It can be cut off at any call, so a record naming the original is
 * saved first and removed last. While it's there, guests don't see the photo
 * (`Photo.pending`), the content page names the file, and a scheduled task
 * keeps trying.
 *
 * The record's phase decides who may delete what, and only one change of phase
 * can win:
 * - `copy`: the original is safe. An organizer may still stop the import.
 * - `delete`: the copy was stored and read back, so the original goes. Too late to stop.
 * - `stop`: the copy goes. The original is never touched again.
 */
export interface PhotoImport {
	phase: "copy" | "delete" | "stop";
	photoId: string;
	sectionId: string;
	filename: string;
	alt: string;
	startedAt: string;
}

export interface ImportContext extends Omit<PluginContext, "storage"> {
	storage: { sections: StorageCollection<Section>; photos: StorageCollection<Photo>; photoChunks: PhotoChunks };
}

/** What the plugin's media permissions give it. EmDash's type covers plugins with fewer. */
export interface Media {
	get(id: string): Promise<MediaItem | null>;
	list(options: { limit: number; mimeType: string; cursor?: string }): Promise<PaginatedResult<MediaItem>>;
	readBytes(id: string, options: { maxBytes: number }): Promise<MediaBytes>;
	delete(id: string): Promise<boolean>;
}
export const mediaOf = (ctx: Pick<PluginContext, "media">) => ctx.media as unknown as Media;

const PREFIX = "photo-import:";
const keyOf = (mediaId: string) => PREFIX + mediaId;
const kvOf = (ctx: ImportContext) => ctx.kv as unknown as KVAccess;

/** Every import that hasn't finished, by the id of its original. */
export async function unfinishedImports(ctx: ImportContext): Promise<Array<PhotoImport & { mediaId: string }>> {
	return (await kvOf(ctx).list(PREFIX)).map(({ key, value }) => ({ ...(value as PhotoImport), mediaId: key.slice(PREFIX.length) }));
}

const task = object({ photoImport: v.string(), n: integer });
const MINUTE = 60_000;

/** The next try, further off each time: 2 minutes, 4, 8, and so on up to a day. */
async function scheduleRetry(ctx: ImportContext, mediaId: string, n: number, now: Date) {
	const at = new Date(now.getTime() + Math.min(2 ** n, 24 * 60) * MINUTE).toISOString();
	// A new name each time: EmDash deletes a finished task by name.
	await ctx.cron!.schedule(`photo-import-${mediaId}-${n}`, { schedule: at, data: { photoImport: mediaId, n } });
}

type Versioned = { value: PhotoImport; revision: string };

/** Remove the copy, then the record. The row goes first, so there's never a row without its bytes. */
async function undo(ctx: ImportContext, mediaId: string, photoId: string) {
	await ctx.storage.photos.delete(photoId);
	await photoStore(ctx.storage.photoChunks).delete(photoId);
	const record = await kvOf(ctx).getVersioned<PhotoImport>(keyOf(mediaId));
	if (record?.value.photoId === photoId) await kvOf(ctx).compareAndDelete(keyOf(mediaId), record.revision);
}

/** Switch an import to `stop` and undo it. False when it has moved on since `from` was read. */
async function abandon(ctx: ImportContext, mediaId: string, from: Versioned): Promise<boolean> {
	const stopping = await kvOf(ctx).compareAndSet(keyOf(mediaId), from.revision, { ...from.value, phase: "stop" });
	if (stopping.applied) await undo(ctx, mediaId, from.value.photoId);
	return stopping.applied;
}

const GONE = "ORIGINAL_GONE";

/** Copy the original into plugin storage, unless an earlier try did. */
async function copy(ctx: ImportContext, mediaId: string, record: PhotoImport, now: Date, fresh: boolean) {
	const { sections, photos, photoChunks } = ctx.storage;
	const store = photoStore(photoChunks);
	if (!fresh && (await photos.exists(record.photoId)) && (await store.get(record.photoId))) return;
	let file: MediaBytes;
	try {
		file = await mediaOf(ctx).readBytes(mediaId, { maxBytes: PHOTO_MAX_BYTES });
	} catch (error) {
		if (await mediaOf(ctx).get(mediaId)) throw error;
		throw new GatheringError(GONE, `“${record.filename}” is no longer in the Media Library, so it can't be imported.`, 404);
	}
	const bytes = new Uint8Array(file.bytes);
	const prepared = preparePhoto(bytes);
	if (!prepared.ok) throw GatheringError.badRequest(prepared.error);
	const photo = upright(prepared, orientationOf(bytes, prepared.contentType));
	if (!photo) throw GatheringError.badRequest("This photo is stored on its side, and only a JPEG can be turned. Save an upright copy and import that.");
	await addPhoto({ sections, photos }, store, record.sectionId, photo, now.toISOString(), { id: record.photoId, alt: record.alt });
}

/** How an import ended, or `running` when another try is still at it. */
type Result = "finished" | "running" | "stopped";

/** What became of an import that moved on while this run was busy. Clears up this run's copy if it was stopped. */
async function overtaken(ctx: ImportContext, mediaId: string, photoId: string): Promise<Result> {
	const current = await kvOf(ctx).get<PhotoImport>(keyOf(mediaId));
	if (current?.photoId === photoId && current.phase !== "stop") return "running";
	if ((await ctx.storage.photos.get(photoId))?.pending === false) return "finished";
	await undo(ctx, mediaId, photoId);
	return "stopped";
}

/** Take an import as far as it will go. Safe to repeat, and to run twice at once. */
async function advance(ctx: ImportContext, mediaId: string, from: Versioned, now: Date, fresh = false): Promise<Result> {
	const { sections, photos } = ctx.storage;
	const kv = kvOf(ctx);
	const key = keyOf(mediaId);
	const { photoId, sectionId, phase } = from.value;
	let deleting = from;
	if (phase === "stop") {
		await undo(ctx, mediaId, photoId);
		return "stopped";
	}
	if (phase === "copy") {
		try {
			await copy(ctx, mediaId, from.value, now, fresh);
		} catch (error) {
			const gone = error instanceof GatheringError && error.code === GONE;
			// With no original there's nothing to import. Unless it's gone because another try just finished.
			if (gone && !(await abandon(ctx, mediaId, from))) return overtaken(ctx, mediaId, photoId);
			throw error;
		}
		const value: PhotoImport = { ...from.value, phase: "delete" };
		const moved = await kv.compareAndSet(key, from.revision, value);
		if (!moved.applied) return overtaken(ctx, mediaId, photoId);
		deleting = { value, revision: moved.revision };
	}
	// A section deleted meanwhile takes the copy with it, so the original has to stay.
	if (!(await sections.exists(sectionId))) {
		await abandon(ctx, mediaId, deleting);
		return "stopped";
	}
	// EmDash answers false when the file is already gone from the library, which is as good.
	await mediaOf(ctx).delete(mediaId);
	if (await mediaOf(ctx).get(mediaId)) throw new Error("the original is still in the Media Library");
	const { applied } = await photos.updateIf(photoId, { where: {}, set: { pending: false } });
	await kv.delete(key);
	return applied ? "finished" : "stopped";
}

/** Copy an image from the Media Library into a section, and delete the original. */
export async function startImport(ctx: ImportContext, input: { mediaId: string; sectionId: string; alt: string }, now: Date): Promise<MediaItem> {
	const { mediaId, sectionId, alt } = input;
	const item = await mediaOf(ctx).get(mediaId);
	if (!item) throw GatheringError.notFound("That image is no longer in the Media Library.");
	if ((item.size ?? 0) > PHOTO_MAX_BYTES) throw GatheringError.badRequest("Photos max out at 8 MB.");
	if ((await ctx.storage.sections.get(sectionId))?.kind !== "section") throw GatheringError.notFound("That section no longer exists.");
	if ((await ctx.storage.photos.count()) >= CAPS.photos) {
		throw GatheringError.badRequest(`A site can hold ${CAPS.photos} private photos, and yours is full. Delete one first.`);
	}
	const record: PhotoImport = { phase: "copy", photoId: crypto.randomUUID(), sectionId, filename: item.filename, alt, startedAt: now.toISOString() };
	// Before the record, so there's never a record that nothing will come back to.
	await scheduleRetry(ctx, mediaId, 1, now);
	const saved = await kvOf(ctx).compareAndSet(keyOf(mediaId), null, record);
	if (!saved.applied) throw GatheringError.conflict(`“${item.filename}” is already being imported.`);
	let result: Result;
	try {
		result = await advance(ctx, mediaId, { value: record, revision: saved.revision }, now, true);
	} catch (error) {
		// Refused before anything was copied: there's nothing to finish.
		if (error instanceof GatheringError) {
			if (error.code === GONE) throw error;
			// Not when another try finished it meanwhile.
			if (!(await abandon(ctx, mediaId, { value: record, revision: saved.revision })) && (await overtaken(ctx, mediaId, record.photoId)) === "finished") return item;
			throw new GatheringError(error.code, `${error.message} “${item.filename}” wasn't imported. It's still in the Media Library, where anyone with its link can open it.`, error.status);
		}
		ctx.log.error("photo import interrupted", { error: String(error) });
		throw new GatheringError("INTERRUPTED", `“${item.filename}” hasn't finished importing. Its original may still be public.`, 500);
	}
	if (result === "running") throw GatheringError.conflict(`“${item.filename}” is still being imported by another try. Look again in a moment.`);
	if (result === "stopped") {
		throw GatheringError.conflict(`“${item.filename}” wasn't imported: someone stopped the import or deleted the section meanwhile. If it's still in the Media Library, anyone with its link can open it.`);
	}
	return item;
}

/** Try an unfinished import again. Null when there is none. */
export async function resumeImport(ctx: ImportContext, mediaId: string, now: Date): Promise<Result | null> {
	const record = await kvOf(ctx).getVersioned<PhotoImport>(keyOf(mediaId));
	return record && advance(ctx, mediaId, record, now);
}

/** Give up on an import: the copy goes and the original stays. Refused once the original is being deleted. */
export async function stopImport(ctx: ImportContext, mediaId: string): Promise<void> {
	const record = await kvOf(ctx).getVersioned<PhotoImport>(keyOf(mediaId));
	if (!record) throw GatheringError.notFound("That import has already finished.");
	if (record.value.phase === "delete" || !(await abandon(ctx, mediaId, record))) {
		throw GatheringError.conflict("Its original is already being deleted, so this import can't be stopped. Try again to finish it.");
	}
}

/** The scheduled task. The next one is set before trying, so being cut off doesn't end the tries. */
export async function retryImport(ctx: ImportContext, data: unknown, clock: () => Date = () => new Date()): Promise<void> {
	const parsed = v.safeParse(task, data);
	if (!parsed.success) return;
	const { photoImport: mediaId, n } = parsed.output;
	if (!(await kvOf(ctx).get(keyOf(mediaId)))) return;
	await scheduleRetry(ctx, mediaId, n + 1, clock());
	try {
		await resumeImport(ctx, mediaId, clock());
	} catch (error) {
		// The content page keeps saying so until a try works or an organizer stops it.
		ctx.log.error("photo import retry failed", { error: String(error) });
	}
}
