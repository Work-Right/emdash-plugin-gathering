import type { StorageCollection } from "emdash";

import type { PhotoBucket } from "../../src/site/bucket.js";
import { PHOTO_MAX_BYTES } from "../../src/site/photos.js";

/**
 * Private photo bytes in plugin storage. A sandboxed plugin can't reach an R2
 * bucket, and the Media Library serves every file to anyone with its link. A
 * row holds up to 700,000 bytes as base64, because a database value has to
 * stay under about 1 MB.
 */
export interface PhotoChunk {
	photoId: string;
	/** How many chunks the photo has. */
	of: number;
	data: string;
}
export type PhotoChunks = StorageCollection<PhotoChunk>;

const CHUNK_BYTES = 700_000;
const CHUNKS_MAX = Math.ceil(PHOTO_MAX_BYTES / CHUNK_BYTES);
/** Chunks in one storage call: few enough for one database request, enough for an 8 MB photo to need only three. */
const PER_CALL = 4;

// Not in TypeScript's libraries yet, and far cheaper than going through a string byte by byte.
type Base64Bytes = Uint8Array & { toBase64?(): string };
const Bytes = Uint8Array as typeof Uint8Array & { fromBase64?(text: string): Uint8Array };

function encode(bytes: Base64Bytes): string {
	if (bytes.toBase64) return bytes.toBase64();
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}
const decode = (text: string): Uint8Array => (Bytes.fromBase64 ? Bytes.fromBase64(text) : Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));

const chunkId = (photoId: string, i: number) => `${photoId}:${i}`;
const ids = (photoId: string, from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, i) => chunkId(photoId, from + i));

/** The stored text of a photo's chunks in order, or null when any is missing. */
async function readChunks(chunks: PhotoChunks, photoId: string): Promise<string[] | null> {
	const out: string[] = [];
	let of = PER_CALL;
	for (let from = 0; from < of; from += PER_CALL) {
		const wanted = ids(photoId, from, Math.min(of, from + PER_CALL));
		const found = await chunks.getMany(wanted);
		if (from === 0) of = Math.min(found.get(wanted[0]!)?.of ?? 0, CHUNKS_MAX);
		for (const id of wanted.slice(0, of - from)) {
			const chunk = found.get(id);
			if (!chunk) return null;
			out.push(chunk.data);
		}
	}
	return out.length ? out : null;
}

export function photoStore(chunks: PhotoChunks): PhotoBucket {
	return {
		/** Resolves only once the whole photo has been read back: an import deletes its original after this. */
		async put(photoId, value) {
			const of = Math.ceil(value.length / CHUNK_BYTES);
			if (of > CHUNKS_MAX) throw new Error("photo too big to store");
			const data = Array.from({ length: of }, (_, i) => encode(value.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES)));
			for (let from = 0; from < of; from += PER_CALL) {
				await chunks.putMany(data.slice(from, from + PER_CALL).map((d, i) => ({ id: chunkId(photoId, from + i), data: { photoId, of, data: d } })));
			}
			const stored = await readChunks(chunks, photoId);
			if (stored?.length !== of || stored.some((d, i) => d !== data[i])) throw new Error("the stored photo doesn't match");
		},
		async get(photoId) {
			const stored = await readChunks(chunks, photoId);
			if (!stored) return null;
			const parts = stored.map(decode);
			const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
			let at = 0;
			for (const part of parts) {
				out.set(part, at);
				at += part.length;
			}
			return { arrayBuffer: async () => out.buffer };
		},
		async delete(keys) {
			await chunks.deleteMany([keys].flat().flatMap((photoId) => ids(photoId, 0, CHUNKS_MAX)));
		},
	};
}
