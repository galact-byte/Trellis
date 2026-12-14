import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 10_000,
    setupFiles: ["./test/setup.ts"],
    ...(process.platform === "win32" && { maxWorkers: 1 }),
    include: ["test/**/*.test.ts"],
    exclude: ["node_modules/**", "dist/**"],
  },
});
