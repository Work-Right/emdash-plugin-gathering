import type { EmailMessage, PluginContext } from "emdash";

import type { FormDefinition } from "../forms/types.js";
import type { Registration } from "../storage.js";
import type { SendResult } from "./result.js";

/** `ctx.email` (present with the `email:send` capability and a configured provider). */
export type EmailAccess = Pick<NonNullable<PluginContext["email"]>, "send">;

// Deliberately loose and linear: one @, no whitespace, a dot in the domain.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmail(value: string): boolean {
	return EMAIL_RE.test(value);
}

/**
 * The answer that holds a registrant's email address: the field named by
 * `settings.emailField`, else the first `email`-type field in the form.
 */
export function findEmailField(form: FormDefinition): string | null {
	const fields = form.pages.flatMap((p) => p.fields);
	const named = form.settings.emailField;
	if (named && fields.some((f) => f.name === named && f.type === "email")) return named;
	return fields.find((f) => f.type === "email")?.name ?? null;
}

/** The registrant's usable email address, or null. */
export function emailOf(form: FormDefinition, registration: Registration): string | null {
	const field = findEmailField(form);
	const value = field ? registration.answers[field] : null;
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return isEmail(trimmed) ? trimmed : null;
}

/**
 * The marker a sandboxed email plugin puts first in its error message, since
 * EmDash's sandboxes keep the message but drop `code` and `retryable`:
 * `[email-error/1 code=INVALID_REQUEST retryable=false] bad address`.
 * Format documented in the README.
 *
 * Only what the sandboxes put in front is accepted before it, as captured on
 * EmDash 1.8.0: "Plugin <id>:<version> hook email:deliver failed: " (Node,
 * dev) and the error's class name, "ComailError: " (Cloudflare). These track
 * EmDash's wording: if it changes, marked errors count as plain ones and stop
 * the run until this is updated. Anything looser would believe a marker in a
 * mail server's reply, which EmDash's own SMTP provider quotes in its errors.
 *
 * Known gap: a provider that throws a server's text with nothing in front
 * can't be told apart from a real marker. The server could then affect only
 * how its own refusal is recorded and whether the run goes on.
 */
const MARKED_ERROR_RE =
	/^(?:Plugin [^\[\]\r\n]{1,150} hook email:deliver failed: )?(?:[A-Za-z]{0,60}Error: )?\[email-error\/1 code=([A-Za-z0-9_.-]{1,64}) retryable=(true|false)\](?: ([\s\S]*))?$/;

/**
 * Send one email through EmDash's pipeline (`ctx.email`, `email:send`
 * capability). The plugin never sees the transport: `send()` resolves on
 * delivery and throws otherwise, so there is no message id.
 *
 * No provider (or the provider vanishing mid-run) is NOT_CONFIGURED and
 * retryable, so a broadcast stops. A thrown error is retryable unless the
 * provider says otherwise (a per-recipient refusal): with `retryable: false`
 * on the error, or with a marker in its message when the error has no `code`.
 */
export async function sendEmail(email: EmailAccess | undefined, message: EmailMessage): Promise<SendResult> {
	// No provider is a site problem, not this recipient's: stop the run.
	if (!email) return { ok: false, code: "NOT_CONFIGURED", retryable: true };
	try {
		await email.send(message);
		return { ok: true, messageId: null };
	} catch (error) {
		const e = (error ?? {}) as { name?: unknown; code?: unknown; retryable?: unknown; message?: unknown };
		const detail = typeof e.message === "string" ? e.message : String(error);
		// EmDash's sandboxes drop the error's name, so there it's known by its message.
		if (e.name === "EmailNotConfiguredError" || /^(?:[A-Za-z]{0,60}Error: )?(?:No email provider is configured|Email is not configured)\./.test(detail)) return { ok: false, code: "NOT_CONFIGURED", retryable: true, detail };
		const code = typeof e.code === "string" && e.code ? e.code : null;
		const own = { code: code ?? "SEND_FAILED", retryable: e.retryable !== false };
		// EmDash stops waiting for a slow provider without stopping it: the message may still go out.
		if (/\bHook timeout after \d+ms|\bexceeded wall-time limit of \d+ms/.test(detail)) return { ok: false, ...own, detail, maybeSent: true };
		const marked = MARKED_ERROR_RE.exec(detail);
		if (!marked) return { ok: false, ...own, detail };
		const [, markedCode, markedRetryable, text] = marked;
		// Go by `code`, not `retryable`: Cloudflare's sandbox can keep `retryable: true` while dropping `code`.
		const result = code ? own : { code: markedCode!, retryable: markedRetryable === "true" };
		// Nothing after the marker: show the whole message rather than a blank reason.
		return { ok: false, ...result, detail: text?.trim() ? text : detail };
	}
}
