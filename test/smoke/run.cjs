// Plain-Node smoke test of the built package, for Node versions vitest does not run on (18, 20).
// Usage: node test/smoke/run.cjs <require|import>. Loads @locksmith/sdk by its own name (package
// self-reference), runs two shared scenarios against fixtures/mock_server.py and checks the
// verify endpoint. No test framework, no dependencies.
"use strict";
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { join } = require("node:path");
const readline = require("node:readline");

const fixtures = join(__dirname, "..", "..", "..", "fixtures");
const canary = require(join(fixtures, "canary.json")).values;

function startMock(name) {
  const child = spawn(process.env.PYTHON || "python3", [join(fixtures, "mock_server.py"), join(fixtures, "scenarios", `${name}.json`)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      const m = /^PORT (\d+)$/.exec(line.trim());
      if (m) {
        rl.close();
        resolve({ url: `http://127.0.0.1:${m[1]}`, child });
      }
    });
  });
}

async function scenario(name, fn) {
  const { url, child } = await startMock(name);
  try {
    await fn(url);
    const v = await (await fetch(`${url}/__mock/verify`)).json();
    assert.deepEqual(v.errors, []);
    assert.equal(v.ok, true);
  } finally {
    child.kill();
  }
}

async function main() {
  const mode = process.argv[2];
  const sdk = mode === "import" ? await import("@locksmith/sdk") : require("@locksmith/sdk");
  const resolved = mode === "import" ? "esm" : require.resolve("@locksmith/sdk");
  if (mode !== "import") assert.match(resolved, /index\.cjs$/);

  await scenario("agent-relay", async (url) => {
    const c = sdk.createAgentClient({ gatewayUrl: url, controlPlaneUrl: url, enrollmentSecret: canary.enrollment_secret });
    const { grants } = await c.listGrants();
    const res = await c.relay({
      secretId: grants[0].secret_id,
      version: grants[0].current_version,
      method: "POST",
      url: "https://api.openai.com/v1/chat/completions",
      headers: [["content-type", "application/json"]],
      body: '{"model":"x"}',
    });
    assert.equal(res.status, 200);
    assert.equal(res.json().id, "chatcmpl-1");
    const printed = String(c) + JSON.stringify(c) + require("node:util").inspect(c, { showHidden: true, depth: null });
    for (const v of Object.values(canary)) assert.ok(!printed.includes(v), "canary leaked");
  });

  await scenario("management-paging", async (url) => {
    const ls = sdk.createLocksmith({ baseUrl: url, token: canary.person_token });
    const ids = [];
    for await (const a of sdk.paginateItems((cursor) => ls.GET("/v1/agents", { params: { query: { limit: 2, cursor } } }).then(sdk.unwrap)))
      ids.push(a.id);
    assert.deepEqual(ids, ["agt_a", "agt_b", "agt_c"]);
  });

  console.log(`smoke ${mode} ok on node ${process.version}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
