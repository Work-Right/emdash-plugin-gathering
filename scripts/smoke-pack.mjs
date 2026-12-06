// Packs the plugin exactly as npm would publish it, installs the tarball
// into a scratch node_modules, and loads both entries the way EmDash does:
// plain Node ESM, by package name. The server entry is what EmDash's virtual
// module imports `createPlugin` from (the native-format contract); the admin
// entry is what its admin registry imports for the plugin's pages and widget.
// Run with `pnpm smoke`; CI runs it on every PR.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
// Under the repo's node_modules, so the peers (emdash, react, kumo) resolve
// from it, and a run killed before the cleanup leaves nothing git can see.
mkdirSync(join(root, "node_modules"), { recursive: true });
const scratch = mkdtempSync(join(root, "node_modules", ".smoke-"));

function fail(msg) {
	console.error(`smoke: ${msg}`);
	process.exitCode = 1;
}

try {
	const out = execFileSync("pnpm", ["pack", "--pack-destination", scratch, "--json"], { cwd: root, encoding: "utf8" });
	const { filename, files } = JSON.parse(out);
	const paths = files.map((f) => f.path);

	const required = [
		"package.json",
		"README.md",
		"LICENSE",
		"dist/index.js",
		"dist/index.d.ts",
		"dist/admin/index.js",
		"dist/admin/index.d.ts",
	];
	for (const path of required) {
		if (!paths.includes(path)) fail(`tarball is missing ${path}`);
	}
	for (const p of paths) {
		if (p.startsWith("tests/") || p.startsWith(".") || p.includes(".test.")) fail(`tarball should not contain ${p}`);
	}

	const dest = join(scratch, "node_modules", ...pkg.name.split("/"));
	mkdirSync(dest, { recursive: true });
	execFileSync("tar", ["-xzf", filename, "-C", dest, "--strip-components=1"]);

	// Import by package name from a module inside the scratch dir, so Node
	// resolves through the installed package's "exports" like a site would.
	// The scratch package.json matters: without it the probe sits in the
	// repo's package scope, and Node's self-reference would load the repo's
	// own dist/ instead of the tarball.
	writeFileSync(join(scratch, "package.json"), `${JSON.stringify({ name: "smoke-site", private: true, type: "module" })}\n`);
	const probe = join(scratch, "probe.mjs");
	writeFileSync(
		probe,
		`export const resolved = import.meta.resolve(${JSON.stringify(pkg.name)});\n` +
			`export const server = await import(${JSON.stringify(pkg.name)});\n` +
			`export const admin = await import(${JSON.stringify(`${pkg.name}/admin`)});\n`,
	);
	const { resolved, server, admin } = await import(pathToFileURL(probe).href);
	if (!fileURLToPath(resolved).startsWith(dest)) {
		fail("the package resolved outside the installed tarball");
	}

	if (typeof server.createPlugin !== "function") fail("createPlugin is not exported");
	if (typeof server.gatheringPlugin !== "function") fail("gatheringPlugin is not exported");
	if (server.VERSION !== pkg.version) fail(`VERSION ${server.VERSION} != package.json ${pkg.version}`);

	const descriptor = server.gatheringPlugin();
	if (descriptor.entrypoint !== pkg.name) fail(`descriptor entrypoint ${descriptor.entrypoint} != ${pkg.name}`);
	if (descriptor.adminEntry !== `${pkg.name}/admin`) fail(`descriptor adminEntry is ${descriptor.adminEntry}`);
	if (descriptor.format !== "native") fail(`descriptor format is ${descriptor.format}`);

	const plugin = server.createPlugin(descriptor.options);
	if (plugin.id !== descriptor.id) fail(`plugin id ${plugin.id} != descriptor id ${descriptor.id}`);
	if (plugin.version !== pkg.version) fail(`plugin version ${plugin.version} != ${pkg.version}`);
	const routes = Object.entries(plugin.routes ?? {});
	if (routes.length === 0) fail("plugin has no routes");
	for (const [name, route] of routes) {
		if (typeof route.handler !== "function") fail(`route ${name} has no handler`);
	}

	// The admin registry looks pages and widgets up by the descriptor's paths and ids.
	for (const { path } of descriptor.adminPages ?? []) {
		if (typeof admin.pages?.[path] !== "function") fail(`admin entry has no page component for ${path}`);
	}
	for (const { id } of descriptor.adminWidgets ?? []) {
		if (typeof admin.widgets?.[id] !== "function") fail(`admin entry has no widget component for ${id}`);
	}

	if (!process.exitCode) {
		console.log(`smoke: ${filename.split("/").pop()} OK (${paths.length} files, ${routes.length} routes)`);
	}
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
