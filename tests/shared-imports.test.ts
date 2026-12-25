import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "../src");

/** Files only the npm (native) build uses. Everything else in src/ also has to run in the sandboxed build. */
const NATIVE = ["index.ts", "native.ts", "site/r2-bucket.ts", "site/cloudflare-env.ts", "cloudflare-workers.d.ts"];
const isNative = (file: string) => NATIVE.includes(file) || file.startsWith("admin/");

/** `emdash/plugin` is the small sandbox-safe entry. `emdash` itself is not. */
const RUNTIME_PACKAGES = ["valibot", "emdash/plugin"];

/** Module specifiers that survive compilation: static, re-exported and dynamic imports, minus `import type`. */
function runtimeImports(file: string): string[] {
	const source = ts.createSourceFile(file, readFileSync(join(SRC, file), "utf8"), ts.ScriptTarget.Latest, true);
	const found: string[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) found.push((node.moduleSpecifier as ts.StringLiteral).text);
		if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) found.push((node.moduleSpecifier as ts.StringLiteral).text);
		if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
			const arg = node.arguments[0];
			found.push(arg && ts.isStringLiteral(arg) ? arg.text : "(computed import)");
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

const shared = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !isNative(f));

describe("shared modules", () => {
	it("covers the route handlers and the pure modules", () => {
		expect(shared).toEqual(expect.arrayContaining(["routes/visitor.ts", "routes/site.ts", "forms/schema.ts", "invites.ts"]));
	});
	it.each(shared)("%s runs without the emdash package, zod or native-only files", (file) => {
		const bad = runtimeImports(file).filter((spec) => {
			if (!spec.startsWith(".")) return !RUNTIME_PACKAGES.includes(spec);
			return isNative(relative(SRC, join(SRC, dirname(file), spec)).replace(/\.js$/, ".ts"));
		});
		expect(bad).toEqual([]);
	});
});
