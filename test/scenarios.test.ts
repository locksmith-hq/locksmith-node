import { describe, expect, it } from "vitest";
import { flows } from "./support/flows.js";
import { impls } from "./support/impls.js";
import { scenarioNames, startMock } from "./support/mock.js";

it("has a flow for every scenario in fixtures/scenarios", () => {
  expect(Object.keys(flows).sort()).toEqual(scenarioNames);
});

describe.each(impls)("%s", (_name, load) => {
  it.each(scenarioNames)("scenario %s", async (scenario) => {
    const sdk = await load();
    const mock = await startMock(scenario);
    try {
      await flows[scenario]!(sdk, mock.url);
      const v = await mock.verify();
      expect(v.errors).toEqual([]);
      expect(v.ok).toBe(true);
    } finally {
      mock.stop();
    }
  });
});
