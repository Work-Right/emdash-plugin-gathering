import type { HttpLike } from "../appview.js";
import type { SendResult } from "./result.js";

/**
 * Bluesky DM transport. Signs in to a dedicated sender account with an app
 * password (created with "Allow access to your direct messages"), then
 * calls `chat.bsky.convo.*` on its PDS with the `atproto-proxy` header so
 * the PDS forwards them to the chat service. All requests go through
 * `ctx.http`, so the PDS host must be in the plugin's `allowedHosts`.
 * Ported from buildtreat's messaging/bsky-dm.ts.
 */

export interface DmConfig {
	/** Handle (or DID) of the sender account. */
	handle: string;
	appPassword: string;
	/** PDS origin, e.g. https://bsky.social. */
	pds: string;
}

export interface DmSession {
	pds: string;
	did: string;
	accessJwt: string;
}

export type DmSessionResult = { ok: true; session: DmSession } | { ok: false; code: string; detail?: string };

export interface LinkFacet {
	index: { byteStart: number; byteEnd: number };
	features: Array<{ $type: "app.bsky.richtext.facet#link"; uri: string }>;
}

/** chat.bsky.convo.sendMessage caps message text at 1000 graphemes. */
export const DM_MAX_GRAPHEMES = 1000;

const CHAT_PROXY = "did:web:api.bsky.chat#bsky_chat";
const TIMEOUT_MS = 10_000;

const segmenter =
	typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

/** User-perceived character count, as the chat service enforces its cap. */
export function graphemeCount(text: string): number {
	return segmenter ? [...segmenter.segment(text)].length : [...text].length;
}

interface XrpcError {
	status: number;
	error: string;
	message?: string;
}

async function xrpcError(res: Response): Promise<XrpcError> {
	let body: unknown = null;
	try {
		body = await res.json();
	} catch {
		// Non-JSON body: fall back to the HTTP status.
	}
	const parsed = (body ?? {}) as { error?: unknown; message?: unknown };
	return {
		status: res.status,
		error: typeof parsed.error === "string" ? parsed.error : `HTTP_${res.status}`,
		...(typeof parsed.message === "string" ? { message: parsed.message } : {}),
	};
}

/** Sign in once per run; the access token outlasts a broadcast. */
export async function createDmSession(http: HttpLike | undefined, cfg: DmConfig): Promise<DmSessionResult> {
	if (!http || !cfg.handle || !cfg.appPassword) return { ok: false, code: "NOT_CONFIGURED" };
	const pds = cfg.pds.replace(/\/+$/, "");
	let res: Response;
	try {
		res = await http.fetch(`${pds}/xrpc/com.atproto.server.createSession`, {
			method: "POST",
			signal: AbortSignal.timeout(TIMEOUT_MS),
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ identifier: cfg.handle, password: cfg.appPassword }),
		});
	} catch (e) {
		return { ok: false, code: "NETWORK", detail: String(e) };
	}
	if (!res.ok) {
		const err = await xrpcError(res);
		return { ok: false, code: err.error, ...(err.message ? { detail: err.message } : {}) };
	}
	let body: { did?: unknown; accessJwt?: unknown };
	try {
		body = (await res.json()) as typeof body;
	} catch {
		return { ok: false, code: "BAD_RESPONSE", detail: "createSession returned non-JSON" };
	}
	if (typeof body.did !== "string" || typeof body.accessJwt !== "string") {
		return { ok: false, code: "BAD_RESPONSE", detail: "createSession returned no token" };
	}
	return { ok: true, session: { pds, did: body.did, accessJwt: body.accessJwt } };
}

/**
 * Whether a failed XRPC call should stop the run: our token (401, or the
 * 400 auth errors PDSes send for an expired or invalid JWT, so Retry signs
 * in again), rate limits, and server trouble. Anything else is an answer
 * about this recipient that a later attempt would repeat.
 */
const AUTH_ERRORS = new Set(["ExpiredToken", "InvalidToken", "AuthRequired", "AuthenticationRequired"]);
function isRetryable(err: XrpcError): boolean {
	return err.status === 401 || err.status === 429 || err.status >= 500 || AUTH_ERRORS.has(err.error);
}

/**
 * Handle → DID through the sender's PDS. A handle that doesn't resolve is
 * a hard UNRESOLVED_HANDLE; PDS trouble is retryable so the run stops
 * instead of failing everyone the outage touches.
 */
export async function resolveHandle(
	http: HttpLike,
	session: DmSession,
	handle: string,
): Promise<{ ok: true; did: string } | { ok: false; code: string; retryable: boolean; detail?: string }> {
	const clean = handle.trim().replace(/^@/, "").toLowerCase();
	if (!clean) return { ok: false, code: "UNRESOLVED_HANDLE", retryable: false };
	let res: Response;
	try {
		res = await http.fetch(
			`${session.pds}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(clean)}`,
			{ signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Authorization: `Bearer ${session.accessJwt}` } },
		);
	} catch (e) {
		return { ok: false, code: "NETWORK", retryable: true, detail: String(e) };
	}
	if (!res.ok) {
		const err = await xrpcError(res);
		if (isRetryable(err)) {
			return { ok: false, code: err.error, retryable: true, ...(err.message ? { detail: err.message } : {}) };
		}
		return { ok: false, code: "UNRESOLVED_HANDLE", retryable: false, ...(err.message ? { detail: err.message } : {}) };
	}
	try {
		const body = (await res.json()) as { did?: unknown };
		if (typeof body.did === "string") return { ok: true, did: body.did };
	} catch {
		// Fall through: a 200 without a DID is a PDS problem, not the handle's.
	}
	return { ok: false, code: "BAD_RESPONSE", retryable: true, detail: "resolveHandle returned no DID" };
}

async function chatCall(
	http: HttpLike,
	session: DmSession,
	nsid: string,
	init: { method: "GET"; query: Record<string, string> } | { method: "POST"; body: unknown },
): Promise<{ ok: true; body: unknown } | { ok: false; unclear: boolean; result: SendResult }> {
	const query = init.method === "GET" ? `?${new URLSearchParams(init.query)}` : "";
	let res: Response;
	try {
		res = await http.fetch(`${session.pds}/xrpc/${nsid}${query}`, {
			method: init.method,
			signal: AbortSignal.timeout(TIMEOUT_MS),
			headers: {
				Authorization: `Bearer ${session.accessJwt}`,
				"atproto-proxy": CHAT_PROXY,
				...(init.method === "POST" ? { "Content-Type": "application/json" } : {}),
			},
			...(init.method === "POST" ? { body: JSON.stringify(init.body) } : {}),
		});
	} catch (e) {
		return { ok: false, unclear: true, result: { ok: false, code: "NETWORK", retryable: true, detail: String(e) } };
	}
	if (res.ok) {
		// A 2xx body that isn't JSON comes back as null; callers decide what
		// that means (for sendMessage, the message was still posted).
		try {
			return { ok: true, body: await res.json() };
		} catch {
			return { ok: true, body: null };
		}
	}
	const err = await xrpcError(res);
	// Other 4xx answers (MessagesDisabled, NotFollowedBySender, BlockedActor,
	// RecipientNotFound, ConvoLocked, …) belong to this recipient.
	return {
		ok: false,
		unclear: err.status >= 500,
		result: { ok: false, code: err.error, retryable: isRetryable(err), ...(err.message ? { detail: err.message } : {}) },
	};
}

/** Open (or find) the 1:1 convo with `did` and post `text`, links as facets. */
export async function sendDm(http: HttpLike, session: DmSession, did: string, text: string): Promise<SendResult> {
	const convo = await chatCall(http, session, "chat.bsky.convo.getConvoForMembers", {
		method: "GET",
		query: { members: did },
	});
	if (!convo.ok) return convo.result;
	const convoId = (convo.body as { convo?: { id?: unknown } } | null)?.convo?.id;
	if (typeof convoId !== "string") {
		return { ok: false, code: "BAD_RESPONSE", retryable: true, detail: "getConvoForMembers returned no convo id" };
	}
	const facets = linkFacets(text);
	const sent = await chatCall(http, session, "chat.bsky.convo.sendMessage", {
		method: "POST",
		body: { convoId, message: { text, ...(facets.length ? { facets } : {}) } },
	});
	if (!sent.ok) {
		// No answer, or a server error: the chat service may have posted it anyway.
		return sent.unclear && !sent.result.ok ? { ...sent.result, maybeSent: true } : sent.result;
	}
	// A 2xx means the DM was posted. Without a readable id it's still sent:
	// calling it a failure would make Retry post it again.
	const id = (sent.body as { id?: unknown } | null)?.id;
	return { ok: true, messageId: typeof id === "string" ? id : null };
}

// An explicit http(s) URL, or a bare domain on a short list of TLDs. A
// false positive turns "v1.2" into a link; a miss only leaves text plain.
const LINK_RE =
	/(^|\s|\()((https?:\/\/\S+)|((?:[a-z0-9-]+\.)+(?:at|com|org|net|social|dev|app|io|me|co|us|uk|ca|xyz)(?:\/\S*)?))/gi;
const TRAILING_PUNCT = /[.,;:!?'"’”]+$/;

/** app.bsky.richtext.facet#link entries for every URL in `text`, byte-indexed. */
export function linkFacets(text: string): LinkFacet[] {
	const enc = new TextEncoder();
	const out: LinkFacet[] = [];
	for (const m of text.matchAll(LINK_RE)) {
		const lead = m[1] ?? "";
		let uri = m[2] ?? "";
		const start = (m.index ?? 0) + lead.length;
		// A bare domain must not swallow the domain part of an email.
		if (!/^https?:\/\//i.test(uri) && start > 0 && text[start - 1] === "@") continue;
		uri = uri.replace(TRAILING_PUNCT, "");
		while (uri.endsWith(")") && (uri.match(/\(/g)?.length ?? 0) < (uri.match(/\)/g)?.length ?? 0)) {
			uri = uri.slice(0, -1);
		}
		if (!uri) continue;
		const byteStart = enc.encode(text.slice(0, start)).length;
		const byteEnd = byteStart + enc.encode(uri).length;
		const href = /^https?:\/\//i.test(uri) ? uri : `https://${uri}`;
		out.push({ index: { byteStart, byteEnd }, features: [{ $type: "app.bsky.richtext.facet#link", uri: href }] });
	}
	return out;
}
