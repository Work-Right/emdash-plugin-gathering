/**
 * New positions that swap rows `i` and `j` of a list in position order. Two
 * writes, not a renumbering of the whole list: in the sandbox each write is one
 * of 30 calls. Rows added at the same moment can share a position; those next
 * to the swap are spread out as well, so the new order holds.
 */
export function swapPositions(positions: number[], i: number, j: number): Array<{ index: number; position: number }> {
	const [lo, hi] = i < j ? [i, j] : [j, i];
	const first = positions[lo]!;
	const last = positions[hi]!;
	const from = positions.indexOf(first);
	const to = positions.lastIndexOf(last);
	if (from === lo && to === hi && first !== last) {
		return [
			{ index: lo, position: last },
			{ index: hi, position: first },
		];
	}
	const order = positions.map((_, index) => index);
	[order[lo], order[hi]] = [hi, lo];
	const run = order.slice(from, to + 1);
	const before = positions[from - 1] ?? first - 1;
	const after = positions[to + 1] ?? last + run.length;
	return run.map((index, k) => ({ index, position: before + ((after - before) * (k + 1)) / (run.length + 1) }));
}
