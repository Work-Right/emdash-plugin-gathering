import type { PhotoBucket } from "../src/site/bucket.js";

/** Map-backed stand-in for the private R2 bucket. Tests only. */
export function fakeBucket(): PhotoBucket & { objects: Map<string, { bytes: Uint8Array; contentType?: string }>; failPut?: boolean } {
	const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
	const b = {
		objects,
		failPut: false,
		async put(key: string, value: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }) {
			if (b.failPut) throw new Error("R2 unavailable");
			objects.set(key, { bytes: new Uint8Array(value), ...(opts?.httpMetadata?.contentType ? { contentType: opts.httpMetadata.contentType } : {}) });
			return {};
		},
		async get(key: string) {
			const o = objects.get(key);
			return o ? { arrayBuffer: async () => o.bytes.slice().buffer as ArrayBuffer } : null;
		},
		async delete(keys: string | string[]) {
			for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
		},
	};
	return b;
}
