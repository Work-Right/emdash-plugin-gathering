// The EmDash registry refuses a file over 128 KB, or a bundle over 256 KB, uncompressed.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const DIST = join(import.meta.dirname, "../dist");
const FILE_MAX = 128 * 1024;
const TOTAL_MAX = 256 * 1024;

const files = readdirSync(DIST, { recursive: true, withFileTypes: true })
	.filter((entry) => entry.isFile())
	.map((entry) => join(entry.parentPath, entry.name))
	.map((path) => ({ path: path.slice(DIST.length + 1), size: statSync(path).size }));
const total = files.reduce((sum, f) => sum + f.size, 0);
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

for (const f of files) console.log(`${kb(f.size).padStart(9)}  ${f.path}`);
console.log(`${kb(total).padStart(9)}  total`);

const over = files.filter((f) => f.size > FILE_MAX);
if (!files.some((f) => f.path === "plugin.mjs")) throw new Error("sandbox/dist has no plugin.mjs. Run the build first.");
if (over.length || total > TOTAL_MAX) {
	console.error(`Over the registry's limits (${kb(FILE_MAX)} a file, ${kb(TOTAL_MAX)} in total).`);
	process.exit(1);
}
