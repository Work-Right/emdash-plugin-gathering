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

export interface AppviewProfile {
	/** Appview-verified handle, lowercased. */
	handle: string;
	displayName?: string;
	avatar?: string;
}

const PROFILES_BATCH = 25;

/**
 * Public profiles for who's-coming cards, from the appview only, in
 * batches of 25 (`app.bsky.actor.getProfiles`). A DID is included only
 * when the appview answers for that exact DID with a verified handle (not
 * `handle.invalid`): a PDS-claimed handle never reaches a card. Failures
 * leave DIDs out; this never throws.
 */
export async function profilesFor(http: HttpLike | undefined, dids: string[]): Promise<Record<string, AppviewProfile>> {
	const out: Record<string, AppviewProfile> = {};
	if (!http) return out;
	for (let i = 0; i < dids.length; i += PROFILES_BATCH) {
		const batch = dids.slice(i, i + PROFILES_BATCH);
		const query = batch.map((d) => `actors=${encodeURIComponent(d)}`).join("&");
		try {
			const res = await http.fetch(`https://${APPVIEW_HOST}/xrpc/app.bsky.actor.getProfiles?${query}`);
			if (!res.ok) continue;
			const body = (await res.json()) as { profiles?: unknown };
			if (!Array.isArray(body.profiles)) continue;
			const wanted = new Set(batch);
			for (const p of body.profiles as Array<Record<string, unknown>>) {
				if (typeof p?.did !== "string" || !wanted.has(p.did) || typeof p.handle !== "string") continue;
				const handle = p.handle.toLowerCase();
				if (handle === "handle.invalid") continue;
				out[p.did] = {
					handle,
					...(typeof p.displayName === "string" ? { displayName: p.displayName } : {}),
					...(typeof p.avatar === "string" ? { avatar: p.avatar } : {}),
				};
			}
		} catch {
			// One failed batch only drops its cards.
		}
	}
	return out;
}

/**
 * DIDs for up to 25 handles in one call. Only a handle the appview has
 * verified for that account counts, so no two handles share a DID. Anyone it
 * doesn't know is left out; this never throws.
 */
export async function didsForHandles(http: HttpLike, handles: string[]): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	if (!handles.length) return out;
	const wanted = new Set(handles.slice(0, PROFILES_BATCH));
	const query = [...wanted].map((h) => `actors=${encodeURIComponent(h)}`).join("&");
	try {
		const res = await http.fetch(`https://${APPVIEW_HOST}/xrpc/app.bsky.actor.getProfiles?${query}`);
		const body = res.ok ? ((await res.json()) as { profiles?: unknown } | null) : null;
		for (const p of Array.isArray(body?.profiles) ? (body.profiles as Array<Record<string, unknown> | null>) : []) {
			if (typeof p?.did === "string" && typeof p.handle === "string" && wanted.has(p.handle.toLowerCase())) out.set(p.handle.toLowerCase(), p.did);
		}
	} catch {
		// The caller falls back to asking for each handle.
	}
	return out;
}
