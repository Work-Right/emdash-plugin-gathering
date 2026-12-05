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
