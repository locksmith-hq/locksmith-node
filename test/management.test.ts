// The generated management client: drift, coverage of the spec and the value-route guard.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { createLocksmith, LocksmithError, paginateItems, unwrap } from "../src/index.js";
import { repoRoot } from "./support/mock.js";

const spec = JSON.parse(readFileSync(join(repoRoot, "spec", "control-plane.json"), "utf8"));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": status >= 400 ? "application/problem+json" : "application/json" },
  });

describe("client", () => {
  it("signs in with the API key in the environment unless a token is given", async () => {
    const f = vi.fn(async (_r: Request) => json(200, { items: [] }));
    const opts = { baseUrl: "http://cp", fetch: f as unknown as typeof fetch };
    const sent = () => f.mock.lastCall![0].headers.get("authorization");
    try {
      vi.stubEnv("LOCKSMITH_API_KEY", "lsuk_from-env");
      const fromEnv = createLocksmith(opts);
      unwrap(await fromEnv.GET("/v1/agents"));
      expect(sent()).toBe("Bearer lsuk_from-env");
      expect(inspect(fromEnv)).not.toContain("lsuk_");
      unwrap(await createLocksmith({ ...opts, token: "person" }).GET("/v1/agents"));
      expect(sent()).toBe("Bearer person");
      // An empty token given on purpose is a mistake, not a reason to sign in as someone else.
      expect(() => createLocksmith({ ...opts, token: "" })).toThrow("token is empty");
      vi.stubEnv("LOCKSMITH_API_KEY", "");
      expect(() => createLocksmith(opts)).toThrow("LOCKSMITH_API_KEY");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sends no org header unless asked", async () => {
    const f = vi.fn(async (_r: Request) => json(200, { items: [] }));
    const c = createLocksmith({ baseUrl: "http://cp/", token: async () => "tok", fetch: f as unknown as typeof fetch });
    unwrap(await c.GET("/v1/agents"));
    const req = f.mock.calls[0]![0];
    expect(req.url).toBe("http://cp/v1/agents");
    expect(req.headers.get("authorization")).toBe("Bearer tok");
    expect(req.headers.has("x-locksmith-org")).toBe(false);
  });

  it("returns undefined for a successful 204", async () => {
    const f = async () => new Response(null, { status: 204 });
    const c = createLocksmith({ baseUrl: "http://cp", token: "t", fetch: f as unknown as typeof fetch });
    expect(unwrap(await c.DELETE("/v1/agents/{agent_id}", { params: { path: { agent_id: "a1" } } }))).toBeUndefined();
  });

  it("throws a LocksmithError with the problem fields", async () => {
    const f = async () => json(403, { title: "Forbidden", detail: "no access", type: "about:blank", status: 403 });
    const c = createLocksmith({ baseUrl: "http://cp", token: "t", fetch: f as unknown as typeof fetch });
    const err = await c.GET("/v1/agents").then(unwrap).catch((e) => e);
    expect(err).toBeInstanceOf(LocksmithError);
    expect(err.status).toBe(403);
    expect(err.title).toBe("Forbidden");
    expect(err.detail).toBe("no access");
    expect(err.problem.title).toBe("Forbidden");
    expect(err.message).toBe("Forbidden: no access (status 403)");
  });
});

describe("transport", () => {
  const client = (f: (r: Request, init: RequestInit) => Promise<Response>, extra = {}) =>
    createLocksmith({ baseUrl: "http://cp", token: "t", fetch: f as unknown as typeof fetch, ...extra });

  it("refuses an empty token and a base URL that is not one", () => {
    expect(() => createLocksmith({ baseUrl: "http://cp", token: "" })).toThrow(/token is empty/);
    expect(() => createLocksmith({ baseUrl: "cp", token: "t" })).toThrow(/baseUrl/);
  });

  it("keeps an id in its path segment", async () => {
    const f = vi.fn(async () => json(200, {}));
    for (const agent_id of ["", ".", ".."])
      await expect(client(f).DELETE("/v1/agents/{agent_id}", { params: { path: { agent_id } } })).rejects.toThrow(/an id must not/);
    expect(f).not.toHaveBeenCalled();
  });

  it("raises an error when a server repeats a cursor", async () => {
    const cursors = ["a", "b", "a"];
    const pages = paginateItems(async () => ({ items: [], next: cursors.shift() }));
    await expect(pages.next()).rejects.toBeInstanceOf(LocksmithError);
    expect(cursors).toEqual([]);
  });

  it("does not follow a redirect", async () => {
    const f = vi.fn(async (r: Request) => {
      expect(r.redirect).toBe("manual");
      return new Response(null, { status: 302, headers: { location: "http://elsewhere/" } });
    });
    const err = await client(f).GET("/v1/agents").then(unwrap).catch((e) => e);
    expect(err).toBeInstanceOf(LocksmithError);
    expect(err.status).toBe(302);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("times out, and reports a network failure, as a LocksmithError", async () => {
    const hang = (_r: Request, init: RequestInit) =>
      new Promise<Response>((_, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason)));
    const slow = await client(hang, { timeoutMs: 20 }).GET("/v1/agents").catch((e) => e);
    expect([slow.name, slow.error]).toEqual(["LocksmithError", "timeout"]);
    const down = await client(async () => Promise.reject(new TypeError("fetch failed"))).GET("/v1/agents").catch((e) => e);
    expect([down.name, down.error]).toEqual(["LocksmithError", "transport"]);
  });
});

describe("unwrap", () => {
  it("keeps a one-time credential readable and out of what is printed", async () => {
    const f = async () => json(201, { agent: { id: "agt_a" }, enrollment_secret: "lse_once" });
    const c = createLocksmith({ baseUrl: "http://cp", token: "t", fetch: f as unknown as typeof fetch });
    const made = unwrap(await c.POST("/v1/agents", { body: { name: "a" } as never }));
    expect(made.enrollment_secret).toBe("lse_once");
    expect(JSON.parse(JSON.stringify(made)).enrollment_secret).toBe("lse_once");
    expect(inspect([made])).toContain("[REDACTED]");
    expect(inspect([made])).not.toContain("lse_once");
  });
});

describe("paginate", () => {
  it("stops with an error when the server repeats a cursor", async () => {
    const seen: number[] = [];
    const walk = async () => {
      for await (const n of paginateItems(async () => ({ items: [1], next: "same" }))) seen.push(n);
    };
    await expect(walk()).rejects.toMatchObject({ error: "bad_response" });
    expect(seen).toEqual([1, 1]);
  });
});

describe("generated code", () => {
  it("matches the spec (run `npm run gen` if this fails)", () => {
    execFileSync(process.execPath, [join(repoRoot, "scripts", "gen.mjs"), "--check"], { stdio: "pipe" });
  });

  it("types every operationId in both specs", () => {
    for (const [file, gen] of [
      ["control-plane.json", "control-plane.ts"],
      ["gateway.json", "gateway.ts"],
    ] as const) {
      const s = JSON.parse(readFileSync(join(repoRoot, "spec", file), "utf8"));
      const text = readFileSync(join(repoRoot, "src", "generated", gen), "utf8");
      const ids = Object.values<Record<string, { operationId?: string }>>(s.paths).flatMap((p) =>
        Object.values(p).flatMap((op) => (op.operationId ? [op.operationId] : [])),
      );
      expect(ids.length).toBeGreaterThan(0);
      for (const id of ids) expect(text, id).toContain(`${id}: {`);
    }
  });

  it("has no route that returns a stored value", () => {
    const matching = Object.keys(spec.paths).filter((p) => /\/(value|material|plaintext)(\/|$)/.test(p) || p.startsWith("/internal/"));
    expect(matching).toEqual([]);
  });
});
