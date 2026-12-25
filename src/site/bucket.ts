/**
 * Where photo bytes live: private storage, never EmDash's media library,
 * which serves files by URL. The native build uses an R2 bucket the site
 * binds (r2-bucket.ts).
 */

/** The slice of R2Bucket the plugin uses. */
export interface PhotoBucket {
	put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
	get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
	delete(keys: string | string[]): Promise<void>;
}
