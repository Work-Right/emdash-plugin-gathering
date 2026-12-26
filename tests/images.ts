/** Minimal valid images for upload tests (no real photos in the repo). */

const crc32 = (bytes: Uint8Array) => {
	let c = ~0;
	for (const b of bytes) {
		c ^= b;
		for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
	}
	return ~c >>> 0;
};

function chunk(type: string, data: number[]): number[] {
	const body = [...type].map((c) => c.charCodeAt(0)).concat(data);
	const len = data.length;
	const crc = crc32(new Uint8Array(body));
	return [len >>> 24, (len >>> 16) & 255, (len >>> 8) & 255, len & 255, ...body, crc >>> 24, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255];
}

const be32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** A PNG of the given size with a tEXt chunk (metadata) that stripping must drop. */
export function pngWithText(width: number, height: number, text = "Comment\0camera notes"): Uint8Array {
	return new Uint8Array([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		...chunk("IHDR", [...be32(width), ...be32(height), 8, 2, 0, 0, 0]),
		...chunk("tEXt", [...text].map((c) => c.charCodeAt(0))),
		...chunk("IDAT", [0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01]),
		...chunk("IEND", []),
	]);
}

/** A PNG of exactly `bytes` bytes, for size limits: its image data is filler (`fill` tells two apart). */
export function pngOfSize(bytes: number, fill = 7): Uint8Array {
	const small = pngWithText(4, 3, "");
	const iend = small.length - 12;
	const out = new Uint8Array(bytes);
	const start = small.slice(0, 33);
	const data = bytes - start.length - 12 - 12;
	out.set(start);
	out.set([...be32(data), ...[..."IDAT"].map((c) => c.charCodeAt(0))], start.length);
	for (let i = 0; i < data; i++) out[start.length + 8 + i] = (i * fill) & 255;
	out.set(small.slice(iend), bytes - 12);
	return out;
}
