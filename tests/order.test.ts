import { expect, it } from "vitest";

import { swapPositions } from "../src/site/order.js";

/** Row names in the order their positions give. */
function after(positions: number[], i: number, j: number) {
	const next = [...positions];
	const writes = swapPositions(positions, i, j);
	for (const { index, position } of writes) next[index] = position;
	expect(new Set(writes.map((w) => next[w.index])).size).toBe(writes.length);
	return { writes: writes.length, order: next.map((position, index) => ({ position, index })).sort((a, b) => a.position - b.position).map((r) => "abcdef"[r.index]).join("") };
}

it("swaps two rows with two writes, whatever gaps there are", () => {
	expect(after([1, 2, 3, 4], 1, 2)).toEqual({ writes: 2, order: "acbd" });
	expect(after([1, 5, 9], 2, 1)).toEqual({ writes: 2, order: "acb" });
	expect(after([1, 2, 3, 4], 0, 2)).toEqual({ writes: 2, order: "cbad" });
});

it("still swaps rows that share a position, moving only those beside them", () => {
	expect(after([1, 1], 0, 1)).toEqual({ writes: 2, order: "ba" });
	expect(after([1, 2, 2, 3], 1, 2)).toEqual({ writes: 2, order: "acbd" });
	expect(after([1, 2, 2, 3], 2, 3)).toEqual({ writes: 3, order: "abdc" });
	expect(after([1, 2, 2, 2, 3, 4], 0, 1)).toEqual({ writes: 4, order: "bacdef" });
	expect(after([5, 5, 5], 1, 2)).toEqual({ writes: 3, order: "acb" });
	expect(after([1.9, 2, 2, 2.1], 1, 2)).toEqual({ writes: 2, order: "acbd" });
});
