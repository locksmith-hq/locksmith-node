// Agent client behaviour the shared scenarios cannot show with a scripted server: concurrency,
// the 60-second renewal window, the origin check and option validation.
import { describe, expect, it, vi } from "vitest";
import { createAgentClient, LocksmithError, RENEW_BEFORE_MS } from "../src/index.js";

const T0 = Date.parse("2030-01-01T00:00:00Z");

function fakeServer(expiresInMs = 15 * 60_000) {
  let minted = 0;
  const calls: string[] = [];
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.pathname === "/v1/agent-tokens" || url.pathname === "/v1/workload-tokens") {
      minted++;
      await new Promise((r) => setTimeout(r, 10));
      return Response.json({
        access_token: `tok-${minted}`,
        token_type: "Bearer",
        expires_in: 900,
        expires_at: new Date(T0 + expiresInMs).toISOString(),
      });
    }
    const auth = new Headers(init?.headers).get("authorization");
    if (url.pathname === "/v1/grants") return Response.json({ agent_id: "a", grants: [], auth });
    if (url.pathname === "/v1/mcp/upstreams") return Response.json({ upstreams: ["github"] });
    return new Response("{}", { status: 404 });
  });
  return { f: f as unknown as typeof fetch, calls, minted: () => minted };
}

describe("token handling", () => {
  it("exchanges once for concurrent callers", async () => {
    const s = fakeServer();
    const c = createAgentClient({ gatewayUrl: "http://gw", controlPlaneUrl: "http://cp", enrollmentSecret: "lse_x", fetch: s.f, now: () => T0 });
    await Promise.all(Array.from({ length: 10 }, () => c.listGrants()));
    expect(s.minted()).toBe(1);
  });

  it("reuses the token until 60 s before expiry, then renews before the call", async () => {
    const s = fakeServer();
    let now = T0;
    const c = createAgentClient({ gatewayUrl: "http://gw", controlPlaneUrl: "http://cp", enrollmentSecret: "lse_x", fetch: s.f, now: () => now });
    await c.listGrants();
    now = T0 + 15 * 60_000 - RENEW_BEFORE_MS - 1;
    await c.listGrants();
    expect(s.minted()).toBe(1);
    now = T0 + 15 * 60_000 - RENEW_BEFORE_MS;
    const g = (await c.listGrants()) as unknown as { auth: string };
    expect(s.minted()).toBe(2);
    expect(g.auth).toBe("Bearer tok-2");
    expect(s.calls).toEqual(["POST /v1/agent-tokens", "GET /v1/grants", "GET /v1/grants", "POST /v1/agent-tokens", "GET /v1/grants"]);
  });

  it("reads a workload OIDC token from a provider on every exchange", async () => {
    const s = fakeServer(30_000); // always inside the renewal window
    const provider = vi.fn(async () => "oidc");
    const c = createAgentClient({ gatewayUrl: "http://gw", controlPlaneUrl: "http://cp", workload: { policy: "lsw_p", token: provider }, fetch: s.f, now: () => T0 });
    await c.listGrants();
    await c.listGrants();
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("uses a token given directly without any exchange", async () => {
    const s = fakeServer();
    const c = createAgentClient({ gatewayUrl: "http://gw", token: () => "direct", fetch: s.f });
    const g = (await c.listGrants()) as unknown as { auth: string };
    expect(g.auth).toBe("Bearer direct");
    expect(s.minted()).toBe(0);
    expect(await c.listMcpUpstreams()).toEqual(["github"]);
  });
});

describe("authorizedFetch", () => {
  it("adds the token for the gateway and refuses any other origin", async () => {
    const s = fakeServer();
    const c = createAgentClient({ gatewayUrl: "http://gw/base", token: "t", fetch: s.f });
    expect(c.mcpUrl).toBe("http://gw/base/mcp");
    await c.authorizedFetch("http://gw/v1/grants");
    const err = await c.authorizedFetch("http://elsewhere/v1/grants").catch((e) => e);
    expect(err).toBeInstanceOf(LocksmithError);
    expect(err.error).toBe("foreign_origin");
    expect(s.calls).toEqual(["GET /v1/grants"]);
  });
});

describe("options", () => {
  it("needs a gateway URL and exactly one credential", () => {
    const base = { gatewayUrl: "http://gw", controlPlaneUrl: "http://cp" };
    expect(() => createAgentClient({ ...base })).toThrow(LocksmithError);
    expect(() => createAgentClient({ controlPlaneUrl: "http://cp", enrollmentSecret: "x", gatewayUrl: "" })).toThrow(/gatewayUrl/);
    expect(() => createAgentClient({ ...base, enrollmentSecret: "x", token: "y" })).toThrow(/only one/);
    expect(() => createAgentClient({ gatewayUrl: "http://gw", enrollmentSecret: "x" })).toThrow(/controlPlaneUrl/);
  });

  it("wraps a network failure without its request", async () => {
    const f = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const c = createAgentClient({ gatewayUrl: "http://gw", controlPlaneUrl: "http://cp", enrollmentSecret: "lse_x", fetch: f });
    const err = await c.listGrants().catch((e) => e);
    expect(err).toBeInstanceOf(LocksmithError);
    expect(err.status).toBe(0);
    expect(err.error).toBe("transport");
  });
});
