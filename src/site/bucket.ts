/**
 * The private photo bucket. Bytes live in an R2 bucket the **site** binds
 * (wrangler `r2_buckets`), never in EmDash's media library, which serves
 * files by URL. Plugin options must be serializable, so the plugin is given
 * the binding's name and looks it up per request through
 * `cloudflare:workers`, as EmDash's own R2 storage and AI-moderation plugin
 * do (verified on a scratch EmDash 1.7.0 site; see docs/plans/2026-12-05-sections-photos.md).
 */

/** The slice of R2Bucket the plugin uses. */
export interface PhotoBucket {
	put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
	get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
	delete(keys: string | string[]): Promise<void>;
}

export const DEFAULT_PHOTOS_BINDING = "SITE_MEDIA";
const BINDING_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function isBindingName(name: string): boolean {
	return BINDING_RE.test(name);
}

function isBucket(value: unknown): value is PhotoBucket {
	if (value === null || typeof value !== "object") return false;
	const b = value as Record<string, unknown>;
	return typeof b.put === "function" && typeof b.get === "function" && typeof b.delete === "function";
}

/** The bound bucket, or null when not on Workers or the binding isn't there. */
export async function bucketFromEnv(name: string): Promise<PhotoBucket | null> {
	try {
		const { env } = await import("./cloudflare-env.js");
		const value = env[name];
		return isBucket(value) ? value : null;
	} catch {
		return null;
	}
}
