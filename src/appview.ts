/**
 * The handle a DID currently has, as the Bluesky appview verifies it
 * (bidirectional handle <-> DID check). A PDS can claim any handle, so
 * handle-based invites only ever match this value. Needs the
 * `network:request` capability with `public.api.bsky.app` allowed.
 */

export const APPVIEW_HOST = "public.api.bsky.app";

export interface HttpLike {
	fetch(url: string, init?: RequestInit): Promise<Response>;
}

export async function verifiedHandleFor(
	http: HttpLike | undefined,
	did: string,
): Promise<string | null> {
	if (!http) return null;
	const url = `https://${APPVIEW_HOST}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`;
	try {
		const res = await http.fetch(url);
		if (!res.ok) return null;
		const body: unknown = await res.json();
		if (body === null || typeof body !== "object") return null;
		const { did: gotDid, handle } = body as { did?: unknown; handle?: unknown };
		if (gotDid !== did || typeof handle !== "string") return null;
		const normalized = handle.toLowerCase();
		return normalized === "handle.invalid" ? null : normalized;
	} catch {
		return null;
	}
}
