import * as v from "valibot";

import { GatheringError } from "./errors.js";

/**
 * Input validation shared by both builds. valibot rather than zod, which
 * alone is bigger than the registry's 256 KB bundle cap. Use these helpers
 * instead of valibot's own `object`, `strictObject` and `record`: those accept
 * arrays, and `record` drops keys such as `constructor`, a legal field name.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const recordOnly = v.check<unknown, string>(isRecord, "Expected an object.");

/** An object with these fields; unknown keys are dropped. */
export const object = <const E extends v.ObjectEntries>(entries: E) => v.pipe(v.unknown(), recordOnly, v.object(entries));

/** An object with these fields; unknown keys are refused. Built on `object`: valibot's own costs another kilobyte. */
export const strictObject = <const E extends v.ObjectEntries>(entries: E) =>
	v.pipe(
		v.unknown(),
		recordOnly,
		v.rawCheck(({ dataset, addIssue }) => {
			const input = dataset.value;
			if (!isRecord(input)) return;
			for (const [key, value] of Object.entries(input)) {
				if (!Object.hasOwn(entries, key)) addIssue({ message: `There's no “${key.slice(0, 60)}” setting.`, path: [{ type: "object", origin: "key", input, key, value }] });
			}
		}),
		v.object(entries),
	);

/** Any object, every key kept except a smuggled `__proto__`. */
export const record = v.pipe(
	v.custom<Record<string, unknown>>(isRecord, "Expected an object."),
	v.transform((value) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== "__proto__"))),
);

// valibot's own maxLength counts an emoji as two or more characters.
const atMost = (max: number) =>
	v.check<string, string>((value) => value.length <= max || Array.from(value).length <= max, `Use at most ${max} characters.`);

/** Text of up to `max` characters, counted by code point. Use this for every text limit, never `v.maxLength`. */
export const maxText = (max: number) => v.pipe(v.string(), atMost(max));

const atLeast = (min: number) =>
	v.minLength<string, number, string>(min, min === 1 ? "Can't be blank." : `Use at least ${min} characters.`);

export const text = (min: number, max: number) => v.pipe(v.string(), atLeast(min), atMost(max));

/** Trimmed text; the limits apply after trimming. */
export const trimmed = (min: number, max: number) => v.pipe(v.string(), v.trim(), atLeast(min), atMost(max));

export const integer = v.pipe(v.number(), v.safeInteger());

const DATE = String.raw`(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|02-(?:0[1-9]|1\d|2[0-8])))`;
const TIME = String.raw`(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?`;
const ZONE = String.raw`(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)`;
const DATE_TIME_RE = new RegExp(`^${DATE}T${TIME}${ZONE}$`);

/** A real calendar date and time with a zone. valibot's own check allows 30 February. */
export const isoDateTime = (message: string) => v.pipe(v.string(), v.regex(DATE_TIME_RE, message));

/** Per-field messages: `{ _errors, field: { _errors, … } }`, the shape EmDash gives its own validation errors. */
interface ErrorTree {
	_errors: string[];
	[field: string]: ErrorTree | string[];
}

function errorTree(issues: readonly v.BaseIssue<unknown>[]): ErrorTree {
	const root: ErrorTree = { _errors: [] };
	for (const issue of issues) {
		let node = root;
		for (const { key } of issue.path ?? []) {
			const name = String(key);
			if (name === "_errors") continue;
			// defineProperty: a key such as "__proto__" must become a plain own field.
			if (!Object.hasOwn(node, name)) {
				Object.defineProperty(node, name, { value: { _errors: [] }, enumerable: true, writable: true, configurable: true });
			}
			node = node[name] as ErrorTree;
		}
		node._errors.push(issue.message);
	}
	return root;
}

/** The parsed input, or the 400 EmDash itself answers when a route's input is invalid. */
export function parseInput<S extends v.GenericSchema>(schema: S, input: unknown): v.InferOutput<S> {
	const result = v.safeParse(schema, input);
	if (!result.success) {
		throw new GatheringError("VALIDATION_ERROR", "Invalid request body", 400, errorTree(result.issues));
	}
	return result.output;
}
