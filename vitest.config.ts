import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		include: ["tests/**/*.test.{ts,tsx}"],
		// Admin page tests opt into jsdom per file and share the kumo stand-in.
		setupFiles: ["tests/admin/setup.tsx"],
	},
});
