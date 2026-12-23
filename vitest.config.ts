import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000,
    // `npm run coverage` (CI) fails under these. Never lower them to make a change pass: write the test.
    coverage: {
      include: ["src/**"],
      exclude: ["src/generated/**"],
      thresholds: { lines: 85, statements: 85, functions: 85, branches: 85 },
    },
  },
});
