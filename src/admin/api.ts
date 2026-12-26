/**
 * Talking to the plugin's routes from the admin. `apiFetch` (from
 * emdash/plugin-utils) adds the `X-EmDash-Request: 1` header EmDash requires
 * on every private plugin route; the helpers here unwrap EmDash's
 * `{ success, data }` envelope and turn errors into `ApiError`.
 */
import { apiFetch } from "emdash/plugin-utils";
import * as React from "react";

export const API = "/_emdash/api/plugins/gathering";

/** EmDash role levels. */
export const ROLE = { SUBSCRIBER: 10, CONTRIBUTOR: 20, AUTHOR: 30, EDITOR: 40, ADMIN: 50 } as const;

/** A failed route: the HTTP status, the server's message and any details (e.g. field errors). */
export class ApiError extends Error {
	readonly status: number;
	readonly details: Record<string, unknown> | undefined;
	constructor(status: number, message: string, details?: Record<string, unknown>) {
		super(message);
		this.name = "ApiError";
		this.status = status;
		this.details = details;
	}
}

async function toError(res: Response): Promise<ApiError> {
	const body = (await res.json().catch(() => null)) as { error?: { message?: unknown; details?: unknown } } | null;
	const message = typeof body?.error?.message === "string" ? body.error.message : `Request failed (${res.status})`;
	const details = body?.error?.details && typeof body.error.details === "object" ? (body.error.details as Record<string, unknown>) : undefined;
	return new ApiError(res.status, message, details);
}

function query(input: Record<string, string | undefined>): string {
	const params = new URLSearchParams();
	for (const [k, v] of Object.entries(input)) if (v !== undefined) params.set(k, v);
	const s = params.toString();
	return s ? `?${s}` : "";
}

async function unwrap<T>(res: Response): Promise<T> {
	if (!res.ok) throw await toError(res);
	const body = (await res.json()) as { data: T };
	return body.data;
}

/** POST a JSON route. */
export async function call<T>(route: string, body: unknown = {}): Promise<T> {
	return unwrap<T>(
		await apiFetch(`${API}/${route}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
	);
}

/** GET a route with its input as the query string. */
export async function get<T>(route: string, input: Record<string, string | undefined> = {}): Promise<T> {
	return unwrap<T>(await apiFetch(`${API}/${route}${query(input)}`));
}

/** A raw route (CSV, photo bytes): the response itself, or an ApiError. */
export async function rawFetch(route: string, input: Record<string, string | undefined>, method: "GET" | "POST" = "POST"): Promise<Response> {
	const res =
		method === "GET"
			? await apiFetch(`${API}/${route}${query(input)}`)
			: await apiFetch(`${API}/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
	if (!res.ok) throw await toError(res);
	return res;
}

/** POST raw bytes (photo upload): `?query` carries the rest of the input. */
export async function upload<T>(route: string, input: Record<string, string>, body: Blob): Promise<T> {
	return unwrap<T>(
		await apiFetch(`${API}/${route}${query(input)}`, {
			method: "POST",
			headers: { "Content-Type": body.type || "application/octet-stream" },
			body,
		}),
	);
}

const FILENAME_RE = /filename="([^"]+)"/;

/** Save a response as a file, named by its content-disposition. */
export async function downloadResponse(res: Response, fallbackName: string): Promise<void> {
	const name = FILENAME_RE.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
	const url = URL.createObjectURL(await res.blob());
	const a = document.createElement("a");
	a.href = url;
	a.download = name;
	document.body.appendChild(a);
	a.click();
	a.remove();
	// Some browsers (Safari) start the download asynchronously; revoking at once can cancel it.
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const MAX_FIELD_MESSAGES = 3;

/** "sectionId" → "Section id". */
const humanize = (key: string) => {
	const words = key.replace(/([A-Z])/g, " $1").toLowerCase();
	return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The messages in a route's validation details (`{ _errors, field: { _errors, … } }`), each naming its field. */
function fieldMessages(details: Record<string, unknown> | undefined, labels: Record<string, string>): string[] {
	const out: string[] = [];
	const walk = (node: unknown, where: string) => {
		if (typeof node !== "object" || node === null) return;
		const { _errors: errors, ...fields } = node as Record<string, unknown>;
		if (!Array.isArray(errors)) return;
		for (const message of errors) out.push(where ? `${where}: ${String(message)}` : String(message));
		for (const [key, child] of Object.entries(fields)) {
			const name = /^\d+$/.test(key) ? String(Number(key) + 1) : where ? humanize(key).toLowerCase() : (labels[key] ?? humanize(key));
			walk(child, where ? `${where} ${name}` : name);
		}
	};
	walk(details, "");
	return out;
}

/**
 * A thrown value as a message for the page. When a route refused its input,
 * that's which fields and why, not just "Invalid request body"; `labels`
 * says what the page calls a field, where that isn't its key.
 */
export function messageOf(error: unknown, fallback = "Something went wrong.", labels: Record<string, string> = {}): string {
	if (error instanceof ApiError) {
		const fields = fieldMessages(error.details, labels);
		if (fields.length) {
			const more = fields.length - MAX_FIELD_MESSAGES;
			return fields.slice(0, MAX_FIELD_MESSAGES).join(" ") + (more > 0 ? ` And ${more} more.` : "");
		}
	}
	return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * The signed-in user's EmDash role, from `/_emdash/api/auth/me`. EmDash
 * shows plugin pages to every admin user regardless of role, so pages check
 * this to show an access notice instead of tools the routes would refuse.
 */
export function useRole(): { role: number | null; loading: boolean } {
	const [state, setState] = React.useState<{ role: number | null; loading: boolean }>({ role: null, loading: true });
	React.useEffect(() => {
		let live = true;
		void (async () => {
			try {
				const me = await unwrap<{ role?: unknown }>(await apiFetch("/_emdash/api/auth/me"));
				if (live) setState({ role: typeof me.role === "number" ? me.role : null, loading: false });
			} catch {
				if (live) setState({ role: null, loading: false });
			}
		})();
		return () => {
			live = false;
		};
	}, []);
	return state;
}
