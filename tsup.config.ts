import { defineConfig } from "tsup";

// One source, two outputs: dist/index.js (ESM) and dist/index.cjs (CommonJS), each with its own
// declaration file (index.d.ts and index.d.cts). openapi-fetch stays a dependency; it ships both too.
export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  dts: true,
  target: "node18",
  platform: "node",
  sourcemap: true,
  clean: true,
  shims: false,
  splitting: false,
});
