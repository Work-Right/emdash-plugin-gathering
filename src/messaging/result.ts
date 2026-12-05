/**
 * One send attempt to one recipient, for either channel. `retryable` failures
 * stop a broadcast run (Retry resumes there); the rest mark that recipient
 * failed and the run moves on.
 */
export type SendResult =
	| { ok: true; messageId: string | null }
	| { ok: false; code: string; retryable: boolean; detail?: string };
