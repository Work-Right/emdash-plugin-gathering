/**
 * A refusal the caller should see: a stable code, a message for people, and
 * the HTTP status it stands for. The shared modules throw this rather than
 * EmDash's `PluginRouteError`, because a sandboxed plugin can't import
 * `emdash` at runtime. The native build turns it back into a
 * `PluginRouteError` (src/native.ts), with the same codes and statuses.
 */
export class GatheringError extends Error {
	readonly code: string;
	readonly status: number;
	readonly details: unknown;

	constructor(code: string, message: string, status = 400, details?: unknown) {
		super(message);
		this.name = "GatheringError";
		this.code = code;
		this.status = status;
		this.details = details;
	}

	static badRequest(message: string, details?: unknown): GatheringError {
		return new GatheringError("BAD_REQUEST", message, 400, details);
	}
	static unauthorized(message: string): GatheringError {
		return new GatheringError("UNAUTHORIZED", message, 401);
	}
	static forbidden(message: string): GatheringError {
		return new GatheringError("FORBIDDEN", message, 403);
	}
	static notFound(message: string): GatheringError {
		return new GatheringError("NOT_FOUND", message, 404);
	}
	static conflict(message: string, details?: unknown): GatheringError {
		return new GatheringError("CONFLICT", message, 409, details);
	}
}
