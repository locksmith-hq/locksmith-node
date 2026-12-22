// The SDK as three implementations: the TypeScript source, and the built ESM and CommonJS
// outputs, loaded the way a consumer would. Scenario and canary tests run against all three.
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as source from "../../src/index.js";
import type { SdkModule } from "./flows.js";
import { repoRoot } from "./mock.js";

const require = createRequire(import.meta.url);

export const impls: [string, () => Promise<SdkModule>][] = [
  ["src", async () => source],
  ["dist esm", async () => (await import(pathToFileURL(join(repoRoot, "dist", "index.js")).href)) as SdkModule],
  ["dist cjs", async () => require(join(repoRoot, "dist", "index.cjs")) as SdkModule],
];
