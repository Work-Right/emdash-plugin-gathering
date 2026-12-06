import { describe, expect, it } from "vitest";

import { sniffPhotoType } from "../src/site/photo-types.js";

const bytes = (...parts: Array<number[] | string>) =>
	new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

describe("sniffPhotoType", () => {
	it("reads the format from the file's signature", () => {
		expect(sniffPhotoType(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
		expect(sniffPhotoType(bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("image/png");
		expect(sniffPhotoType(bytes("RIFF", [4, 0, 0, 0], "WEBP"))).toBe("image/webp");
	});

	it("refuses anything else, including truncated signatures", () => {
		expect(sniffPhotoType(bytes("GIF89a"))).toBeNull();
		expect(sniffPhotoType(bytes([0xff, 0xd8]))).toBeNull();
		expect(sniffPhotoType(bytes("RIFF", [4, 0, 0, 0], "WAVE"))).toBeNull();
		expect(sniffPhotoType(new Uint8Array())).toBeNull();
	});
});
