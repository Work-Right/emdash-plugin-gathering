import { vi } from "vitest";

/** A stand-in for the EmDash API: plugin routes by name, plus auth/me. */
export type Handler = (body: unknown, url: URL) => unknown;

export interface Call {
	route: string;
	method: string;
	body: unknown;
	url: URL;
}

const PLUGIN = "/_emdash/api/plugins/gathering/";

/** A failed route: EmDash's `{ success: false, error }` envelope. */
export function fail(status: number, message: string, details?: Record<string, unknown>): Response {
	return Response.json({ success: false, error: { code: "ERR", message, ...(details ? { details } : {}) } }, { status });
}

/**
 * Stub global fetch. Handlers return data (wrapped as `{ success, data }`)
 * or a Response (sent as is). Unknown routes are a 500 so tests fail loudly.
 */
export function stubApi(handlers: Record<string, Handler>, opts: { role?: number } = {}) {
	const calls: Call[] = [];
	const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(String(input instanceof Request ? input.url : input), "https://site.test");
		if (url.pathname === "/_emdash/api/auth/me") {
			return Response.json({ success: true, data: { id: "u1", email: "me@example.com", role: opts.role ?? 50 } });
		}
		if (!url.pathname.startsWith(PLUGIN)) return new Response("unexpected", { status: 500 });
		const route = url.pathname.slice(PLUGIN.length);
		const raw = init?.body;
		let body: unknown = raw;
		if (typeof raw === "string") {
			try {
				body = JSON.parse(raw);
			} catch {
				body = raw;
			}
		}
		const headers = new Headers(init?.headers);
		if (headers.get("X-EmDash-Request") !== "1") return fail(403, "Missing required header");
		calls.push({ route, method: init?.method ?? "GET", body, url });
		const handler = handlers[route];
		if (!handler) return fail(500, `No stub for ${route}`);
		const out = await handler(body, url);
		return out instanceof Response ? out : Response.json({ success: true, data: out });
	});
	vi.stubGlobal("fetch", fetchMock);
	return { calls, fetchMock, callsTo: (route: string) => calls.filter((c) => c.route === route) };
}
