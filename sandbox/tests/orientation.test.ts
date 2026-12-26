import { describe, expect, it } from "vitest";

import { imageSize } from "../../src/site/image-size.js";
import { preparePhoto } from "../../src/site/photos.js";
import { exif, jpegWith, pngWithChunk, pngWithText } from "../../tests/images.js";
import { orientationOf, upright } from "../src/orientation.js";

const jpeg = "image/jpeg" as const;

describe("which way up a photo goes", () => {
	it.each([1, 2, 3, 4, 5, 6, 7, 8])("reads and keeps %i, and nothing else from the EXIF", (o) => {
		for (const little of [true, false]) {
			const original = jpegWith(40, 30, exif(o, little));
			expect(orientationOf(original, jpeg)).toBe(o);
			const prepared = preparePhoto(original);
			if (!prepared.ok) throw new Error(prepared.error);
			const photo = upright(prepared, o)!;
			expect(orientationOf(photo.bytes, jpeg)).toBe(o);
			expect(Buffer.from(photo.bytes).includes("CAM")).toBe(false);
			expect([photo.width, photo.height]).toEqual(o > 4 ? [30, 40] : [40, 30]);
			// Still a photo: the same picture, with the same size in its own header.
			expect(imageSize(photo.bytes, jpeg)).toEqual({ width: 40, height: 30 });
			const again = preparePhoto(photo.bytes);
			expect(again.ok && Buffer.compare(again.bytes, prepared.bytes)).toBe(0);
		}
	});

	it("takes no tag, or a broken one, as upright", () => {
		const cut = jpegWith(40, 30, exif(6).slice(0, 12));
		const wild = exif(6);
		wild[4] = 255;
		wild[7] = 255;
		for (const b of [jpegWith(40, 30), jpegWith(40, 30, exif(0)), jpegWith(40, 30, exif(9)), cut, jpegWith(40, 30, wild), jpegWith(40, 30, []), new Uint8Array([0xff, 0xd8]), new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 0])]) {
			expect(orientationOf(b, jpeg)).toBe(1);
		}
		expect(orientationOf(pngWithText(4, 3), "image/png")).toBe(1);
	});

	it("reads a PNG's and a WebP's too, which can't be kept", () => {
		const png = pngWithChunk("eXIf", exif(6));
		expect(orientationOf(png, "image/png")).toBe(6);
		const tiff = exif(3);
		const webp = new Uint8Array([..."RIFF"].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0], [..."WEBPVP8 "].map((c) => c.charCodeAt(0)), [3, 0, 0, 0, 1, 2, 3, 0], [..."EXIF"].map((c) => c.charCodeAt(0)), [tiff.length, 0, 0, 0], tiff));
		expect(orientationOf(webp, "image/webp")).toBe(3);
		const prepared = preparePhoto(png);
		expect(prepared.ok && upright(prepared, 6)).toBeNull();
	});
});
