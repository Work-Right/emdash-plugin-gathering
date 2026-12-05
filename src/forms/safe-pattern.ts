/**
 * Organizer-written validation patterns run against visitor input inside the
 * site's Worker, so a catastrophically backtracking pattern would let a
 * visitor stall the site. At save time we reject the shapes that cause
 * exponential backtracking in JS regexes:
 * - a quantified group whose body itself contains a quantifier: (a+)+, (x{2,}){3,}
 * - a quantified group containing alternation, whose branches may overlap: (a|aa)*
 * - backreferences (\1, \k<name>)
 * Plus inputs are capped (320 / 2000 chars) before any pattern runs.
 * This is a conservative heuristic: it rejects some safe patterns, and never
 * accepts the classic nested-quantifier ones.
 */

const QUANTIFIER_START = new Set(["*", "+", "?", "{"]);

export function unsafePatternReason(pattern: string): string | null {
	if (/\\[1-9]|\\k</.test(pattern)) return "Validation pattern can't use backreferences.";

	// Stack of open groups: does the body contain a quantifier / an alternation?
	const stack: Array<{ quantified: boolean; alternation: boolean }> = [];
	let inClass = false;
	for (let i = 0; i < pattern.length; i++) {
		const ch = pattern[i]!;
		if (ch === "\\") {
			i++; // skip the escaped character
			continue;
		}
		if (inClass) {
			if (ch === "]") inClass = false;
			continue;
		}
		if (ch === "[") {
			inClass = true;
			continue;
		}
		if (ch === "(") {
			stack.push({ quantified: false, alternation: false });
			// Skip group modifiers like (?: (?= (?! (?<name> so their '?' isn't read as a quantifier.
			if (pattern[i + 1] === "?") i++;
			continue;
		}
		if (ch === ")") {
			const inner = stack.pop() ?? { quantified: false, alternation: false };
			const next = pattern[i + 1];
			const quantifiedGroup = next !== undefined && QUANTIFIER_START.has(next) && next !== "?";
			if (quantifiedGroup && inner.quantified) {
				return "Validation pattern has a repeated group containing a repeat (like (a+)+), which can hang on some inputs.";
			}
			if (quantifiedGroup && inner.alternation) {
				return "Validation pattern repeats a group with alternatives (like (a|aa)*), which can hang on some inputs.";
			}
			// A quantified group counts as a quantifier inside its parent.
			const parent = stack[stack.length - 1];
			if (parent && (inner.quantified || quantifiedGroup)) parent.quantified = true;
			continue;
		}
		if (ch === "|" && stack.length > 0) {
			stack[stack.length - 1]!.alternation = true;
			continue;
		}
		if ((ch === "*" || ch === "+" || ch === "{") && stack.length > 0) {
			stack[stack.length - 1]!.quantified = true;
		}
	}
	return null;
}
