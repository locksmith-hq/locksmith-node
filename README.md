# @locksmith/sdk

[Locksmith](https://github.com/locksmith-hq/locksmith) clients for Node.js 22 and later, built as both CommonJS and ESM with type declarations
for each. Apache-2.0.

- **Management client** (`createLocksmith`): a typed client for the control plane, generated from
  [`spec/control-plane.json`](spec/control-plane.json) with openapi-typescript and called through
  openapi-fetch. Signed in with an API key or a person's access token.
- **Agent client** (`createAgentClient`): what an agent calls. It exchanges an enrollment secret or a
  CI/Kubernetes OIDC token for a short-lived agent token, keeps it fresh, lists grants, relays HTTP
  calls through the gateway, gets AWS credentials, uses KMS keys and lists MCP upstreams. It never holds
  a stored secret.

## Install

Not on npm yet. From a checkout of this repository:

```sh
npm ci
npm pack               # builds dist/ and writes locksmith-sdk-0.1.0-beta.1.tgz, installable with `npm i ./locksmith-sdk-0.1.0-beta.1.tgz`
```

```js
const { createAgentClient } = require("@locksmith/sdk"); // CommonJS
import { createAgentClient } from "@locksmith/sdk";      // ESM
```

## Management client

```ts
import { createLocksmith, unwrap, paginateItems, LocksmithError } from "@locksmith/sdk";

const ls = createLocksmith({
  baseUrl: "https://hub.example.com",
  token: apiKey,   // or a person's token, or a function read on every request; left out: LOCKSMITH_API_KEY
  org: "org_team", // optional: sent as X-Locksmith-Org; an API key belongs to one workspace and needs none
});

const agent = unwrap(await ls.GET("/v1/agents/{agent_id}", { params: { path: { agent_id: "agt_a" } } }));

for await (const a of paginateItems((cursor) =>
  ls.GET("/v1/agents", { params: { query: { cursor, limit: 50 } } }).then(unwrap),
)) {
  console.log(a.id, a.name);
}

try {
  unwrap(await ls.GET("/v1/agents/{agent_id}", { params: { path: { agent_id: "agt_missing" } } }));
} catch (e) {
  if (e instanceof LocksmithError) console.error(e.status, e.title, e.detail); // 404 Not Found no such agent
}
```

`unwrap` returns the data (or `undefined` for a 204) and throws `LocksmithError` for a problem+json.
`paginate` yields whole `{ items, next }` pages; `paginateItems` yields their items. No route returns a stored
secret value. For the few that answer with a file (a certificate chain, a log export), pass openapi-fetch's
`parseAs: "text"` or `"arrayBuffer"`.

## Agent client

```ts
import { createAgentClient } from "@locksmith/sdk";

const agent = createAgentClient({
  gatewayUrl: "https://gw.example.com",        // or LOCKSMITH_GATEWAY_URL
  controlPlaneUrl: "https://hub.example.com",  // or LOCKSMITH_CONTROL_PLANE_URL
  enrollmentSecret: process.env.LOCKSMITH_ENROLLMENT_SECRET,
  // or, in CI / Kubernetes:
  // workload: { policy: "lsw_ci_deploy", token: () => readOidcToken() },
});

const { grants } = await agent.listGrants();
const g = grants[0];
const res = await agent.relay({
  secretId: g.secret_id,
  version: g.current_version,
  method: "POST",
  url: "https://api.openai.com/v1/chat/completions",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ model: "gpt-x" }), // a string goes as text; a Uint8Array goes as body_base64
});
console.log(res.status, res.text()); // the upstream status is data: a 404 here is not an exception

const creds = await agent.awsCredentials({ role_arn: "arn:aws:iam::123456789012:role/deploy" });
process.stdout.write(creds.toCredentialProcess()); // for an AWS CLI credential_process helper

// A KMS key the agent has a grant on, without ever holding the key. Strings are taken as UTF-8.
const sealed = await agent.kms.encrypt("kms_orders", { plaintext: "4111...", context: "order=42" });
const opened = await agent.kms.decrypt("kms_orders", { ciphertext: sealed.ciphertext, context: "order=42" });
opened.plaintext; // Uint8Array; printing `opened` shows [REDACTED]

const upstreams = await agent.listMcpUpstreams();
// agent.mcpUrl and agent.authorizedFetch (adds the token, refuses other origins) plug into MCP clients.
```

The token is exchanged on the first call (or on `await agent.authenticate()`), reused, and exchanged
again before a call when it has less than 60 seconds left (its life is counted from `expires_in` on the
local clock); concurrent calls share one exchange. A 401 from the gateway fails that call and drops the
token, so the next call exchanges again. A token minted elsewhere can be passed as `token` instead (a string or a function).

Errors are `LocksmithError`: `status` (0 when no response arrived), and either `title`/`detail` from a
control-plane problem or `error` (the gateway's slug, such as `no_grant`), `requestId`, `detail` when the gateway
explains the refusal and, for `bad_request`, `reason`. The SDK's own slugs are `transport`, `timeout`, `bad_response`, `bad_config` and
`foreign_origin`. There are no retries, and no redirect is followed. A call takes at most 30 seconds
(`timeoutMs`), and every agent call takes an `AbortSignal`: `agent.listGrants({ signal })`.

### Secrets

The enrollment secret, OIDC token, agent token and person token live only in closures; no property,
`String()`, `JSON.stringify` or `util.inspect` of a client shows them, and the SDK never writes to the
console. `AwsCredentials` keeps `SecretAccessKey` and `SessionToken` in private fields: they are readable
as properties but print as `[REDACTED]`; `toCredentialProcess()` is the one deliberate way to get them
as JSON. KMS plaintexts and data keys are kept the same way. Management responses that carry a one-time
credential stay plain data, but `console.log` shows the credential as `[REDACTED]` after `unwrap`.

## Regenerate

```sh
npm run gen        # src/generated/control-plane.ts and gateway.ts from spec/, with openapi-typescript
npm run gen:check  # fails if the committed files differ (also run by the tests)
```

`spec/` and `fixtures/` are shared by the Locksmith SDKs in every language and synced into this repository;
run it after a sync and commit the result. The generated files are marked as generated.

## Test

```sh
npm ci
npm test               # builds dist/, then runs vitest
npm run coverage       # the same tests; fails under 85% of the code in src/ outside src/generated/
npm run lint
npm run typecheck
npm run check:package  # publint and are-the-types-wrong on the packed package
```

The tests start `python3 fixtures/mock_server.py` for every scenario in `fixtures/scenarios` and
run each one three times: against the TypeScript source, the built ESM file and the built CommonJS file.
A canary test feeds the values in `fixtures/canary.json` in as credentials and checks that none of
them appears in any error, printed form or console output. `test/package.test.ts` installs the package
into a temporary project and checks `require`, `import` and the TypeScript types of both.
