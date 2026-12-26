import { emdashPluginTest } from "@emdash-cms/plugin-test/config";
import { defineConfig } from "vitest/config";

// Tests run in workerd, with the built plugin behind EmDash's real sandbox runner.
export default defineConfig({ plugins: [emdashPluginTest()], test: { fileParallelism: false, include: ["tests/**/*.test.ts"], testTimeout: 40_000 } });
