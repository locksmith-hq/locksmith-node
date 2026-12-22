// Starts fixtures/mock_server.py for one scenario and verifies it afterwards.
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const fixtures = join(repoRoot, "fixtures");

type CanaryKey =
  | "enrollment_secret"
  | "agent_token"
  | "agent_token_2"
  | "person_token"
  | "oidc_token"
  | "aws_secret"
  | "aws_session"
  | "kms_plaintext"
  | "kms_data_key";
export const canary: Record<CanaryKey, string> = JSON.parse(readFileSync(join(fixtures, "canary.json"), "utf8")).values;

export const scenarioNames: string[] = readdirSync(join(fixtures, "scenarios"))
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.replace(/\.json$/, ""))
  .sort();

export interface Mock {
  url: string;
  verify(): Promise<{ ok: boolean; errors: string[]; remaining: number }>;
  stop(): void;
}

export async function startMock(scenario: string): Promise<Mock> {
  const python = process.env.PYTHON ?? "python3";
  const child: ChildProcess = spawn(python, [join(fixtures, "mock_server.py"), join(fixtures, "scenarios", `${scenario}.json`)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("mock server did not print PORT")), 10_000);
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`mock server exited with ${code}`)));
    const rl = createInterface({ input: child.stdout! });
    rl.on("line", (line) => {
      const m = /^PORT (\d+)$/.exec(line.trim());
      if (m) {
        clearTimeout(timer);
        rl.close();
        resolve(Number(m[1]));
      }
    });
  });
  const url = `http://127.0.0.1:${port}`;
  return {
    url,
    async verify() {
      const res = await fetch(`${url}/__mock/verify`);
      return (await res.json()) as { ok: boolean; errors: string[]; remaining: number };
    },
    stop() {
      child.kill();
    },
  };
}
