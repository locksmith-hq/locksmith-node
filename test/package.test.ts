// The built package works as a consumer installs it: `require` and `import` resolve through the
// exports map to dist/index.cjs and dist/index.js, and TypeScript finds index.d.cts / index.d.ts.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { repoRoot } from "./support/mock.js";

let consumer: string;

beforeAll(() => {
  consumer = mkdtempSync(join(tmpdir(), "locksmith-consumer-"));
  mkdirSync(join(consumer, "node_modules", "@locksmith"), { recursive: true });
  symlinkSync(repoRoot, join(consumer, "node_modules", "@locksmith", "sdk"), "dir");
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "consumer", private: true }));
});

afterAll(() => {
  rmSync(consumer, { recursive: true, force: true });
});

const node = (args: string[]) => execFileSync(process.execPath, args, { cwd: consumer, encoding: "utf8" }).trim();

const probe = `
  const ok = typeof sdk.createLocksmith === "function" && typeof sdk.createAgentClient === "function"
    && typeof sdk.unwrap === "function" && typeof sdk.paginate === "function"
    && new sdk.LocksmithError(404, { problem: { title: "Not Found" } }) instanceof Error;
  const c = sdk.createLocksmith({ baseUrl: "http://cp", token: "t" });
  console.log(JSON.stringify({ ok, get: typeof c.GET }));
`;

describe("built package", () => {
  it("loads with require()", () => {
    const out = node(["-e", `const sdk = require("@locksmith/sdk"); ${probe}; console.log(require.resolve("@locksmith/sdk"))`]);
    const [first, resolved] = out.split("\n");
    expect(JSON.parse(first!)).toEqual({ ok: true, get: "function" });
    expect(resolved).toMatch(/dist[\\/]index\.cjs$/);
  });

  it("loads with import", () => {
    const out = node([
      "--input-type=module",
      "-e",
      `import * as sdk from "@locksmith/sdk"; import { createAgentClient } from "@locksmith/sdk"; ${probe}; console.log(import.meta.resolve("@locksmith/sdk"), typeof createAgentClient)`,
    ]);
    const [first, resolved] = out.split("\n");
    expect(JSON.parse(first!)).toEqual({ ok: true, get: "function" });
    expect(resolved).toMatch(/dist\/index\.js function$/);
  });

  it("has types for both conditions", () => {
    writeFileSync(
      join(consumer, "esm.mts"),
      `import { createLocksmith, unwrap, type AgentClient } from "@locksmith/sdk";
       const c = createLocksmith({ baseUrl: "http://cp", token: "t" });
       export const p = c.GET("/v1/agents").then(unwrap).then((page) => page.items.map((a) => a.id));
       export type A = AgentClient;\n`,
    );
    writeFileSync(
      join(consumer, "cjs.cts"),
      `import sdk = require("@locksmith/sdk");
       const c = sdk.createAgentClient({ gatewayUrl: "http://gw", token: "t" });
       export const g: Promise<sdk.GrantList> = c.listGrants();\n`,
    );
    writeFileSync(
      join(consumer, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { module: "node16", moduleResolution: "node16", target: "ES2022", strict: true, noEmit: true, lib: ["ES2022", "DOM"], skipLibCheck: false, types: [] },
        files: ["esm.mts", "cjs.cts"],
      }),
    );
    const tsc = join(repoRoot, "node_modules", "typescript", "bin", "tsc");
    const trace = execFileSync(process.execPath, [tsc, "-p", consumer, "--traceResolution"], { cwd: consumer, encoding: "utf8" });
    expect(trace).toMatch(/dist\/index\.d\.ts'/);
    expect(trace).toMatch(/dist\/index\.d\.cts'/);
  });
});
