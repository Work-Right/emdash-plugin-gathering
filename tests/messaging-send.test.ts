import { describe, expect, it, vi } from "vitest";

import { sendEmail } from "../src/messaging/email.js";

const msg = { to: "a@example.com", subject: "Hi", text: "Body", html: "<p>Body</p>" };

describe("sendEmail (ctx.email)", () => {
	it("is NOT_CONFIGURED (stop the run) without ctx.email", async () => {
		expect(await sendEmail(undefined, msg)).toEqual({ ok: false, code: "NOT_CONFIGURED", retryable: true });
	});

	it("passes the message through and has no message id", async () => {
		const send = vi.fn(async () => {});
		expect(await sendEmail({ send }, msg)).toEqual({ ok: true, messageId: null });
		expect(send).toHaveBeenCalledWith(msg);
	});

	it("treats a provider error as retryable by default", async () => {
		const send = vi.fn(async () => {
			throw new Error("relay down");
		});
		expect(await sendEmail({ send }, msg)).toEqual({ ok: false, code: "SEND_FAILED", retryable: true, detail: "relay down" });
	});

	it("honors a provider's retryable: false and code", async () => {
		const err = Object.assign(new Error("mailbox unavailable"), { code: "REJECTED", retryable: false });
		const send = vi.fn(async () => {
			throw err;
		});
		expect(await sendEmail({ send }, msg)).toEqual({ ok: false, code: "REJECTED", retryable: false, detail: "mailbox unavailable" });
	});

	it("maps EmDash's missing-provider error to NOT_CONFIGURED", async () => {
		const err = Object.assign(new Error("No email provider is configured."), { name: "EmailNotConfiguredError" });
		const send = vi.fn(async () => {
			throw err;
		});
		expect(await sendEmail({ send }, msg)).toMatchObject({ ok: false, code: "NOT_CONFIGURED", retryable: true });
	});
});

describe("sendEmail with a marked error (sandboxed email plugins)", () => {
	const thrown = (message: string, fields: Record<string, unknown> = {}) =>
		sendEmail(
			{
				send: async () => {
					throw Object.assign(new Error(message), fields);
				},
			},
			msg,
		);
	const REFUSED = "[email-error/1 code=INVALID_REQUEST retryable=false]";

	// What each EmDash sandbox puts in front of the plugin's own message.
	it.each([
		["Node and dev", "Plugin comail:0.2.0 hook email:deliver failed: "],
		["Cloudflare, error name kept in the message", "ComailError: "],
		["Cloudflare, message as thrown", ""],
		["a plain Error's name", "Error: "],
		["a prerelease plugin version", "Plugin comail:1.0.0-rc.1+b hook email:deliver failed: "],
		["both at once", "Plugin comail:0.2.0 hook email:deliver failed: ComailError: "],
	])("reads the marker: %s", async (_, prefix) => {
		expect(await thrown(`${prefix}${REFUSED} bad address`)).toEqual({ ok: false, code: "INVALID_REQUEST", retryable: false, detail: "bad address" });
		expect(await thrown(`${prefix}[email-error/1 code=RATE_LIMITED retryable=true] slow down`)).toEqual({
			ok: false,
			code: "RATE_LIMITED",
			retryable: true,
			detail: "slow down",
		});
	});

	it("goes by the marker when only retryable survived, as on Cloudflare", async () => {
		expect(await thrown("ComailError: [email-error/1 code=RATE_LIMITED retryable=true] slow down", { retryable: true })).toMatchObject({
			code: "RATE_LIMITED",
			retryable: true,
		});
		expect(await thrown(`${REFUSED} bad address`, { retryable: true })).toMatchObject({ code: "INVALID_REQUEST", retryable: false });
		expect(await thrown(`${REFUSED} bad address`, { code: "", retryable: true })).toMatchObject({ code: "INVALID_REQUEST", retryable: false });
	});

	it("keeps the error's own fields when it has a code, and drops the marker from the detail", async () => {
		expect(await thrown(`${REFUSED} slow down`, { code: "RATE_LIMITED", retryable: true })).toEqual({
			ok: false,
			code: "RATE_LIMITED",
			retryable: true,
			detail: "slow down",
		});
	});

	it("shows the whole message when nothing follows the marker, so the organizer always sees something", async () => {
		for (const message of [REFUSED, `${REFUSED} `, `${REFUSED}  `, `ComailError: ${REFUSED}`]) {
			expect(await thrown(message), message).toEqual({ ok: false, code: "INVALID_REQUEST", retryable: false, detail: message });
			expect(await thrown(message, { code: "OWN" }), message).toEqual({ ok: false, code: "OWN", retryable: true, detail: message });
		}
	});

	it("keeps long and multi-line text whole", async () => {
		const text = `línea 1\n[línea 2]: ${"x".repeat(20_000)}`;
		expect(await thrown(`${REFUSED} ${text}`)).toMatchObject({ code: "INVALID_REQUEST", detail: text });
	});

	it("isn't fooled by a marker inside the relayed text", async () => {
		const real = "[email-error/1 code=RATE_LIMITED retryable=true]";
		expect(await thrown(`Plugin comail:0.2.0 hook email:deliver failed: ${real} upstream said: ${REFUSED} no`)).toEqual({
			ok: false,
			code: "RATE_LIMITED",
			retryable: true,
			detail: `upstream said: ${REFUSED} no`,
		});
	});

	it.each([
		["not at the start", `relay down ${REFUSED} bad address`],
		["after a line break", `relay down\nError: ${REFUSED} bad address`],
		["after other brackets", `[relay] said: ${REFUSED} bad address`],
		["in a server reply quoted by EmDash's SMTP provider", `SMTP RCPT TO failed: 451 busy: ${REFUSED} t`],
		["in a mailbox refusal from EmDash's SMTP provider", `Mailbox unavailable (550 busy: ${REFUSED} t). The server rejected the sender or recipient.`],
		["after other text and a colon", `SMTP said: ${REFUSED} bad address`],
		["after another hook's failure", `Plugin comail:0.2.0 hook email:beforeSend failed: ${REFUSED} bad address`],
		["after an error name that isn't letters only", `Comail2Error: ${REFUSED} bad address`],
		["an unknown version", "[email-error/2 code=INVALID_REQUEST retryable=false] bad address"],
		["an illegal code", "[email-error/1 code=BAD REQUEST retryable=false] bad address"],
		["a code over 64 characters", `[email-error/1 code=${"A".repeat(65)} retryable=false] bad address`],
		["no retryable", "[email-error/1 code=INVALID_REQUEST] bad address"],
		["text glued to the bracket", `${REFUSED}bad address`],
	])("treats a marker it can't trust as a plain error: %s", async (_, message) => {
		expect(await thrown(message)).toEqual({ ok: false, code: "SEND_FAILED", retryable: true, detail: message });
		expect(await thrown(message, { retryable: false })).toEqual({ ok: false, code: "SEND_FAILED", retryable: false, detail: message });
	});

	it("still reports a missing provider as NOT_CONFIGURED", async () => {
		expect(await thrown(`${REFUSED} x`, { name: "EmailNotConfiguredError" })).toMatchObject({ code: "NOT_CONFIGURED", retryable: true });
	});

	it.each(["Hook timeout after 5000ms", "Error: Plugin mail exceeded wall-time limit of 30000ms during hook:email:deliver"])("says a send EmDash gave up on may have gone out: %s", async (message) => {
		expect(await thrown(message)).toMatchObject({ code: "SEND_FAILED", retryable: true, maybeSent: true });
	});

	it.each(["No email provider is configured. Install one.", "Error: No email provider is configured. Install one.", "Email is not configured. No email provider is available."])(
		"knows a missing provider by its message, since the sandboxes drop the name: %s",
		async (message) => {
			expect(await thrown(message)).toMatchObject({ code: "NOT_CONFIGURED", retryable: true });
			expect(await thrown(`550 ${message}`)).toMatchObject({ code: "SEND_FAILED" });
		},
	);
});
