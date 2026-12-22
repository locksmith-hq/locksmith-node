#!/usr/bin/env node
// Regenerates src/generated/*.ts from spec/ with openapi-typescript (the version pinned in
// package.json). `--check` fails if the committed files differ.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// Run by node itself: Windows cannot spawn the .cmd shim in node_modules/.bin without a shell.
const cli = join(root, "node_modules", "openapi-typescript", "bin", "cli.js");
const specs = [
  { spec: "control-plane.json", out: "control-plane.ts" },
  { spec: "gateway.json", out: "gateway.ts" },
];
const check = process.argv.includes("--check");
const stale = [];

function emit(out, text) {
  const dest = join(root, "src", "generated", out);
  if (!check) return writeFileSync(dest, text);
  if (!existsSync(dest) || readFileSync(dest, "utf8") !== text) stale.push(`src/generated/${out}`);
}

const { sensitive } = JSON.parse(readFileSync(join(root, "spec", "sensitive.json"), "utf8"));
const names = sensitive.map((n) => `  ${JSON.stringify(n)},\n`).join("");
emit(
  "sensitive.ts",
  `// GENERATED from spec/sensitive.json. Do not edit: run \`npm run gen\`.\nexport const SENSITIVE_FIELDS = [\n${names}] as const;\n`,
);
for (const { spec, out } of specs) {
  const types = execFileSync(process.execPath, [cli, `spec/${spec}`], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const source = readFileSync(join(root, "spec", "SOURCE"), "utf8").trim();
  const text =
    `// GENERATED from spec/${spec} (locksmith ${source}) by openapi-typescript. Do not edit: run \`npm run gen\`.\n` +
    types;
  emit(out, text);
}
if (stale.length) {
  console.error(`stale generated files (run \`npm run gen\`): ${stale.join(", ")}`);
  process.exit(1);
}
