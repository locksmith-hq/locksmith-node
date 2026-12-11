#!/usr/bin/env node
// Regenerates src/generated/*.ts from ../spec with openapi-typescript (the version pinned in
// package.json). `--check` regenerates into a temp dir and fails if the committed files differ.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bin = join(root, "node_modules", ".bin", process.platform === "win32" ? "openapi-typescript.cmd" : "openapi-typescript");
const specs = [
  { spec: "control-plane.json", out: "control-plane.ts" },
  { spec: "gateway.json", out: "gateway.ts" },
];
const check = process.argv.includes("--check");
const tmp = mkdtempSync(join(tmpdir(), "locksmith-gen-"));
let stale = [];
try {
  for (const { spec, out } of specs) {
    const target = join(tmp, out);
    execFileSync(bin, [join(root, "..", "spec", spec), "-o", target], { stdio: ["ignore", "ignore", "inherit"] });
    const source = readFileSync(join(root, "..", "spec", "SOURCE"), "utf8").trim();
    const text =
      `// GENERATED from spec/${spec} (locksmith ${source}) by openapi-typescript. Do not edit: run \`npm run gen\`.\n` +
      readFileSync(target, "utf8");
    const dest = join(root, "src", "generated", out);
    if (check) {
      let current = "";
      try {
        current = readFileSync(dest, "utf8");
      } catch {}
      if (current !== text) stale.push(`src/generated/${out}`);
    } else {
      writeFileSync(dest, text);
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
if (stale.length) {
  console.error(`stale generated files (run \`npm run gen\`): ${stale.join(", ")}`);
  process.exit(1);
}
