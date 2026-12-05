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
 * Send one email through EmDash's pipeline (`ctx.email`, `email:send`
 * capability). The plugin never sees the transport: `send()` resolves on
 * delivery and throws otherwise, so there is no message id.
 *
 * No provider (or the provider vanishing mid-run) is NOT_CONFIGURED and
 * retryable, so a broadcast stops. A thrown error is retryable unless the provider sets `retryable: false`
 * on it (a per-recipient refusal); a string `code` on the error is kept.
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
		if (e.name === "EmailNotConfiguredError") return { ok: false, code: "NOT_CONFIGURED", retryable: true, detail };
		return {
			ok: false,
			code: typeof e.code === "string" && e.code ? e.code : "SEND_FAILED",
			retryable: e.retryable !== false,
			detail,
		};
	}
}
