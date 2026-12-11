// No value from fixtures/canary.json may appear in any error, printed form or console output of
// the SDK, across every scenario. The flows feed the canary values in as the credentials.
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flows } from "./support/flows.js";
import { impls } from "./support/impls.js";
import { canary, scenarioNames, startMock } from "./support/mock.js";

function printedForms(x: unknown): string[] {
  const out: string[] = [];
  const tryPush = (f: () => unknown) => {
    try {
      const v = f();
      if (v !== undefined) out.push(String(v));
    } catch {
      /* some forms do not exist for some values */
    }
  };
  tryPush(() => String(x));
  tryPush(() => JSON.stringify(x));
  tryPush(() => inspect(x, { depth: null, showHidden: true, getters: true }));
  tryPush(() => inspect(x, { depth: null, showHidden: true, customInspect: false }));
  if (x instanceof Error) {
    out.push(x.message, x.stack ?? "");
    let cause: unknown = x.cause;
    while (cause) {
      out.push(...printedForms(cause));
      cause = cause instanceof Error ? cause.cause : undefined;
    }
  }
  return out;
}

const methods = ["log", "info", "warn", "error", "debug", "trace"] as const;

describe.each(impls)("%s", (_name, load) => {
  let console_: string[] = [];
  beforeEach(() => {
    console_ = [];
    for (const m of methods) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void console_.push(inspect(a)));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(scenarioNames)("no canary leaks in scenario %s", async (scenario) => {
    const sdk = await load();
    const mock = await startMock(scenario);
    let seen: unknown[];
    try {
      seen = (await flows[scenario]!(sdk, mock.url)).seen;
      expect((await mock.verify()).ok).toBe(true);
    } finally {
      mock.stop();
    }
    const texts = [...seen.flatMap(printedForms), ...console_];
    expect(texts.length).toBeGreaterThan(seen.length);
    for (const [name, value] of Object.entries(canary)) {
      for (const t of texts) expect(t.includes(value), `${name} leaked`).toBe(false);
    }
    expect(console_).toEqual([]);
  });
});
