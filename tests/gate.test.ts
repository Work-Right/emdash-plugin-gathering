import { describe, expect, it } from "vitest";

import { registrationGate } from "../src/gate.js";

const DEADLINE = "2026-09-08T06:59:59Z";

describe("registrationGate", () => {
	it("is open before the deadline", () => {
		expect(
			registrationGate({ deadline: DEADLINE, now: new Date("2026-09-01T00:00:00Z"), latePass: false }),
		).toEqual({ open: true, closesAt: "2026-09-08T06:59:59.000Z", reason: "open" });
	});
	it("is open exactly at the deadline", () => {
		expect(registrationGate({ deadline: DEADLINE, now: new Date(DEADLINE), latePass: false }).open).toBe(
			true,
		);
	});
	it("closes after the deadline", () => {
		expect(
			registrationGate({ deadline: DEADLINE, now: new Date("2026-09-09T00:00:00Z"), latePass: false }),
		).toEqual({ open: false, closesAt: "2026-09-08T06:59:59.000Z", reason: "closed" });
	});
	it("a late pass reopens it for one person", () => {
		expect(
			registrationGate({ deadline: DEADLINE, now: new Date("2026-09-09T00:00:00Z"), latePass: true }),
		).toEqual({ open: true, closesAt: "2026-09-08T06:59:59.000Z", reason: "latePass" });
	});
	it("fails open on a missing or unparsable deadline", () => {
		for (const deadline of [null, "", "not a date"]) {
			expect(registrationGate({ deadline, now: new Date(), latePass: false })).toEqual({
				open: true,
				closesAt: null,
				reason: "open",
			});
		}
	});
});
