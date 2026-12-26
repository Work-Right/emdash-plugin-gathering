import * as v from "valibot";
import { describe, expect, it } from "vitest";

import { isoDateTime, maxText, object, parseInput, record, strictObject, text, trimmed } from "../src/validation.js";

const ok = (schema: v.GenericSchema, input: unknown) => v.safeParse(schema, input).success;

describe("object helpers", () => {
	it("refuse arrays and null, which valibot's own object and record would let through or drop", () => {
		for (const schema of [object({}), strictObject({}), record]) {
			expect(ok(schema, {})).toBe(true);
			for (const bad of [[], ["a"], null, undefined, "x", 1]) expect(ok(schema, bad), JSON.stringify(bad)).toBe(false);
		}
	});
	it("object drops unknown keys, strictObject refuses them, and record keeps every key", () => {
		expect(v.parse(object({ a: v.string() }), { a: "x", b: 1 })).toEqual({ a: "x" });
		expect(v.parse(strictObject({ a: v.string() }), { a: "x" })).toEqual({ a: "x" });
		const refused = v.safeParse(strictObject({ a: v.string() }), { a: "x", constructor: 1 });
		expect(refused.issues?.map((i) => [v.getDotPath(i), i.message])).toEqual([["constructor", "There's no “constructor” setting."]]);
		// "constructor" is a legal form field name.
		expect(Object.keys(v.parse(record, { constructor: "x", a: 1 }))).toEqual(["constructor", "a"]);
		expect(Object.keys(v.parse(record, JSON.parse('{"__proto__":{"admin":true},"a":1}')))).toEqual(["a"]);
	});
});

describe("text limits", () => {
	it("count an emoji as one character", () => {
		for (const schema of [maxText(3), text(1, 3), trimmed(1, 3)]) {
			expect(ok(schema, "😀😀😀")).toBe(true);
			expect(ok(schema, "😀😀😀😀")).toBe(false);
			expect(ok(schema, "abcd")).toBe(false);
		}
	});
	it("trimmed measures after trimming, and a minimum refuses blank text", () => {
		expect(v.parse(trimmed(1, 3), "  abc  ")).toBe("abc");
		expect(ok(trimmed(1, 3), "   ")).toBe(false);
		expect(ok(text(1, 3), "")).toBe(false);
	});
});

describe("isoDateTime", () => {
	it("takes a full date-time with Z or an offset", () => {
		for (const good of ["2026-09-01T00:00:00Z", "2026-09-01T23:59:59.123-07:00", "2028-02-29T00:00:00+05:30"]) {
			expect(ok(isoDateTime("bad"), good), good).toBe(true);
		}
	});
	it("refuses dates that don't exist and anything without a zone", () => {
		for (const bad of ["2026-02-30T00:00:00Z", "2026-02-29T00:00:00Z", "2026-09-01", "2026-09-01T00:00:00", "2026-09-01 00:00:00Z", "2026-09-01T24:00:00Z", "2026-09-01T00:00:00+0530", "next friday", ""]) {
			expect(ok(isoDateTime("bad"), bad), bad).toBe(false);
		}
	});
});

describe("parseInput", () => {
	const schema = object({ id: v.pipe(v.string(), v.minLength(1, "Too short.")), tags: v.optional(v.array(v.string("Not text."))) });

	it("returns the parsed value", () => {
		expect(parseInput(schema, { id: "a", extra: 1 })).toEqual({ id: "a" });
	});
	it("throws EmDash's own validation error, with details nested by field", () => {
		let thrown: unknown;
		try {
			parseInput(schema, { id: "", tags: ["a", 2] });
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toMatchObject({
			code: "VALIDATION_ERROR",
			status: 400,
			message: "Invalid request body",
			details: { _errors: [], id: { _errors: ["Too short."] }, tags: { _errors: [], 1: { _errors: ["Not text."] } } },
		});
	});
	it("puts a wrong top-level type in the root _errors", () => {
		expect(() => parseInput(schema, [])).toThrow(expect.objectContaining({ details: { _errors: [expect.any(String)] } }));
	});
});
