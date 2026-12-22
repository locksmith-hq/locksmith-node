// One flow per scenario in fixtures/scenarios. Each flow drives the SDK the way the scenario's
// description says, asserts on what came back, and returns every object and error it saw so the
// canary test can check their printed forms.
import { expect } from "vitest";
import type * as Sdk from "../../src/index.js";
import { canary } from "./mock.js";

export type SdkModule = typeof Sdk;

export interface FlowResult {
  /** Everything the flow got from the SDK: clients, results and errors. */
  seen: unknown[];
}

type Flow = (sdk: SdkModule, url: string) => Promise<FlowResult>;

function agent(sdk: SdkModule, url: string, extra: Partial<Sdk.AgentClientOptions> = {}) {
  return sdk.createAgentClient({
    gatewayUrl: url,
    controlPlaneUrl: url,
    ...(extra.workload || extra.token ? {} : { enrollmentSecret: canary.enrollment_secret }),
    ...extra,
  });
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("expected the call to fail");
}

export const flows: Record<string, Flow> = {
  async "agent-relay"(sdk, url) {
    const c = agent(sdk, url);
    const grants = await c.listGrants();
    expect(grants.grants).toHaveLength(1);
    const g = grants.grants[0]!;
    expect([g.project, g.environment]).toEqual(["Checkout", "production"]);
    const res = await c.relay({
      secretId: g.secret_id,
      version: g.current_version!,
      method: "POST",
      url: "https://api.openai.com/v1/chat/completions",
      headers: [["content-type", "application/json"]],
      body: '{"model":"x"}',
    });
    expect(res.status).toBe(200);
    expect(res.headers).toEqual([["content-type", "application/json"]]);
    expect(res.json()).toEqual({ id: "chatcmpl-1", key: "[REDACTED]" });
    return { seen: [c, grants, res] };
  },

  async "agent-token-refresh"(sdk, url) {
    const c = agent(sdk, url);
    const first = await c.listGrants(); // the token is stale on arrival, and used once
    const second = await c.listGrants(); // exchanges again first
    return { seen: [c, first, second] };
  },

  async "aws-credentials"(sdk, url) {
    const c = agent(sdk, url);
    const creds = await c.awsCredentials({ role_arn: "arn:aws:iam::000000000000:role/deploy", duration_secs: 900 });
    expect(creds).toBeInstanceOf(sdk.AwsCredentials);
    expect(creds.AccessKeyId).toBe("ASIAEXAMPLE");
    expect(creds.SecretAccessKey).toBe(canary.aws_secret);
    expect(creds.SessionToken).toBe(canary.aws_session);
    expect(JSON.parse(creds.toCredentialProcess())).toEqual({
      Version: 1,
      AccessKeyId: "ASIAEXAMPLE",
      SecretAccessKey: canary.aws_secret,
      SessionToken: canary.aws_session,
      Expiration: "2099-01-01T00:15:00Z",
    });
    // A spread or Object.entries carries no secret either.
    return { seen: [c, creds, { ...creds }, Object.entries(creds)] };
  },

  async "enrollment-refused"(sdk, url) {
    const c = agent(sdk, url);
    const err = (await caught(c.listGrants())) as Sdk.LocksmithError;
    expect(err).toBeInstanceOf(sdk.LocksmithError);
    expect(err.status).toBe(401);
    expect(err.title).toBe("Unauthorized");
    expect(err.detail).toBe("invalid enrollment secret");
    return { seen: [c, err] };
  },

  async "gateway-unauthenticated"(sdk, url) {
    const c = agent(sdk, url);
    const err = (await caught(c.listGrants())) as Sdk.LocksmithError;
    expect(err).toBeInstanceOf(sdk.LocksmithError);
    expect(err.status).toBe(401);
    expect(err.error).toBe("unauthenticated");
    expect(err.requestId).toBe("req-401");
    return { seen: [c, err] };
  },

  async "management-org-header"(sdk, url) {
    const ls = sdk.createLocksmith({ baseUrl: url, token: () => canary.person_token, org: "org_team" });
    const a = sdk.unwrap(await ls.GET("/v1/agents/{agent_id}", { params: { path: { agent_id: "agt_a" } } }));
    expect(a.id).toBe("agt_a");
    return { seen: [ls, a] };
  },

  async "management-paging"(sdk, url) {
    const ls = sdk.createLocksmith({ baseUrl: url, token: canary.person_token });
    const ids: string[] = [];
    for await (const agentRow of sdk.paginateItems((cursor) =>
      ls.GET("/v1/agents", { params: { query: { limit: 2, cursor } } }).then(sdk.unwrap),
    ))
      ids.push(agentRow.id);
    expect(ids).toEqual(["agt_a", "agt_b", "agt_c"]);
    return { seen: [ls, ids] };
  },

  async "management-problem"(sdk, url) {
    const ls = sdk.createLocksmith({ baseUrl: url, token: canary.person_token });
    const err = (await caught(
      ls.GET("/v1/agents/{agent_id}", { params: { path: { agent_id: "agt_missing" } } }).then(sdk.unwrap),
    )) as Sdk.LocksmithError;
    expect(err).toBeInstanceOf(sdk.LocksmithError);
    expect(err.status).toBe(404);
    expect(err.title).toBe("Not Found");
    expect(err.detail).toBe("no such agent");
    return { seen: [ls, err] };
  },

  async "relay-binary"(sdk, url) {
    const c = agent(sdk, url);
    const res = await c.relay({
      secretId: "0190d8a4-0000-7000-8000-000000000001",
      version: 3,
      method: "GET",
      url: "https://api.openai.com/v1/files/file-1/content",
    });
    expect(res.status).toBe(404);
    expect([...res.body]).toEqual([0, 1, 2, 255]);
    expect(res.headers).toEqual([["content-type", "application/octet-stream"]]);
    return { seen: [c, res] };
  },

  async "relay-refused"(sdk, url) {
    const c = agent(sdk, url);
    const err = (await caught(
      c.relay({ secretId: "0190d8a4-0000-7000-8000-000000000001", version: 3, method: "GET", url: "https://api.openai.com/v1/models" }),
    )) as Sdk.LocksmithError;
    expect(err).toBeInstanceOf(sdk.LocksmithError);
    expect(err.status).toBe(403);
    expect(err.error).toBe("no_grant");
    expect(err.requestId).toBe("req-403");
    return { seen: [c, err] };
  },

  async "workload-token"(sdk, url) {
    const c = agent(sdk, url, { workload: { policy: "lsw_ci_deploy", token: async () => canary.oidc_token } });
    const grants = await c.listGrants();
    expect(grants.grants[0]?.public_id).toBe("sec_openai");
    return { seen: [c, grants] };
  },

  async "token-rejected"(sdk, url) {
    const c = agent(sdk, url);
    const err = (await caught(c.listGrants())) as Sdk.LocksmithError;
    expect(err.status).toBe(401);
    const grants = await c.listGrants(); // a new token
    return { seen: [c, err, grants] };
  },

  async "redirect-refused"(sdk, url) {
    const c = agent(sdk, url);
    const err = (await caught(c.listGrants())) as Sdk.LocksmithError;
    expect(err).toBeInstanceOf(sdk.LocksmithError);
    expect(err.status).toBe(307);
    return { seen: [c, err] };
  },

  async "bad-request-reason"(sdk, url) {
    const c = agent(sdk, url);
    const err = (await caught(c.awsCredentials({ role_arn: "not-an-arn" }))) as Sdk.LocksmithError;
    expect(err).toBeInstanceOf(sdk.LocksmithError);
    expect([err.status, err.error, err.reason, err.requestId]).toEqual([400, "bad_request", "role_arn", "req-400"]);
    return { seen: [c, err] };
  },

  async "mcp-upstreams"(sdk, url) {
    const c = agent(sdk, url);
    expect(await c.listMcpUpstreams()).toEqual(["github", "linear"]);
    return { seen: [c] };
  },

  async "kms-encrypt"(sdk, url) {
    const c = agent(sdk, url);
    const key = "kms_orders";
    const sealed = await c.kms.encrypt(key, { plaintext: canary.kms_plaintext, context: "order=42" });
    expect(sealed.keyVersion).toBe(1);
    const opened = await c.kms.decrypt(key, { ciphertext: sealed.ciphertext, context: "order=42" });
    expect(Buffer.from(opened.plaintext).toString()).toBe(canary.kms_plaintext);
    const moved = await c.kms.reEncrypt(key, { ciphertext: sealed.ciphertext, context: "order=42", newContext: "order=43" });
    expect([moved.keyVersion, moved.sourceKeyVersion]).toEqual([2, 1]);
    const dataKey = await c.kms.generateDataKey(key);
    expect(dataKey).toBeInstanceOf(sdk.KmsDataKey);
    expect(Buffer.from(dataKey.plaintext).toString()).toBe(canary.kms_data_key);
    expect(dataKey.ciphertext.length).toBeGreaterThan(0);
    expect(JSON.stringify(opened)).toContain("[REDACTED]");
    return { seen: [c, sealed, opened, moved, dataKey, { ...dataKey }] };
  },

  async "kms-sign"(sdk, url) {
    const c = agent(sdk, url);
    const key = "kms_orders";
    const message = "release-1.2.3";
    const signed = await c.kms.sign(key, { message });
    expect((await c.kms.verify(key, { message, signature: signed.signature })).valid).toBe(true);
    const { mac } = await c.kms.generateMac(key, { message });
    const checked = await c.kms.verifyMac(key, { message, mac });
    expect(checked.valid).toBe(false);
    return { seen: [c, signed, checked] };
  },
};
