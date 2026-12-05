/** Photo formats the plugin stores. Anything else is refused at upload. */
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type PhotoType = (typeof PHOTO_TYPES)[number];

export const isPhotoType = (t: string): t is PhotoType => (PHOTO_TYPES as readonly string[]).includes(t);

/**
 * The format, from the file's own signature (never a client header):
 * JPEG `FF D8 FF`, PNG's 8-byte signature, or `RIFF....WEBP`.
 */
export function sniffPhotoType(b: Uint8Array): PhotoType | null {
	if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
	const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	if (b.length >= 8 && png.every((v, i) => b[i] === v)) return "image/png";
	const ascii = (at: number) => String.fromCharCode(b[at] ?? 0, b[at + 1] ?? 0, b[at + 2] ?? 0, b[at + 3] ?? 0);
	if (b.length >= 12 && ascii(0) === "RIFF" && ascii(8) === "WEBP") return "image/webp";
	return null;
}
