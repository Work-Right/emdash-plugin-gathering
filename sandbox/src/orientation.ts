import type { PreparedPhoto } from "../../src/site/photos.js";

/**
 * Phones store a photo as the sensor saw it, plus an EXIF tag saying which way
 * up it goes. The npm plugin's upload turns the pixels in the browser. An import
 * has no browser, and stripping the metadata drops the tag, so it's read here
 * and put back on its own: nothing else from the EXIF is kept.
 */

const text = (b: Uint8Array, from: number, length: number) => String.fromCharCode(...b.subarray(from, from + length));

/** Where the file's EXIF starts, or -1. */
function findExif(b: Uint8Array, view: DataView, type: PreparedPhoto["contentType"]): number {
	if (type === "image/jpeg") {
		for (let i = 2; ; ) {
			while (view.getUint8(i) === 0xff) i++;
			const marker = b[i++]!;
			// The picture itself starts here, or the file ends.
			if (marker === 0xda || marker === 0xd9) return -1;
			if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
			if (marker === 0xe1 && text(b, i + 2, 6) === "Exif\0\0") return i + 8;
			i += view.getUint16(i);
		}
	}
	const png = type === "image/png";
	for (let i = png ? 8 : 12; i + 8 <= b.length; ) {
		const size = view.getUint32(png ? i : i + 4, !png);
		if (text(b, png ? i + 4 : i, 4) === (png ? "eXIf" : "EXIF")) return i + 8 + (text(b, i + 8, 6) === "Exif\0\0" ? 6 : 0);
		i += png ? size + 12 : 8 + size + (size % 2);
	}
	return -1;
}

/** 1 to 8, as EXIF counts them; 1 is upright, and what a missing or broken tag means. */
export function orientationOf(b: Uint8Array, type: PreparedPhoto["contentType"]): number {
	const view = new DataView(b.buffer, b.byteOffset, b.length);
	try {
		const start = findExif(b, view, type);
		if (start < 0) return 1;
		const little = view.getUint8(start) === 0x49;
		const dir = start + view.getUint32(start + 4, little);
		for (let n = view.getUint16(dir, little), at = dir + 2; n > 0; n--, at += 12) {
			if (view.getUint16(at, little) !== 0x0112) continue;
			const value = view.getUint16(at + 8, little);
			return value >= 1 && value <= 8 ? value : 1;
		}
	} catch {
		// It points outside the file.
	}
	return 1;
}

/** A stripped photo that shows the right way up. Null when its type can't say which way that is. */
export function upright(photo: PreparedPhoto, orientation: number): PreparedPhoto | null {
	if (orientation === 1) return photo;
	if (photo.contentType !== "image/jpeg") return null;
	const { bytes, width, height } = photo;
	// An EXIF segment with one entry, the orientation, right after the start marker.
	const tag = [0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0];
	const out = new Uint8Array(bytes.length + tag.length);
	out.set(bytes.subarray(0, 2));
	out.set(tag, 2);
	out.set(bytes.subarray(2), 2 + tag.length);
	// 5 to 8 lie on their side.
	return { ...photo, bytes: out, ...(orientation > 4 ? { width: height, height: width } : {}) };
}
