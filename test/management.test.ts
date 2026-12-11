// The generated management client: drift, coverage of the spec and the value-route guard.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createLocksmith, LocksmithError, unwrap, VALUE_ROUTE_DENYLIST } from "../src/index.js";
import { nodeRoot, repoRoot } from "./support/mock.js";

const spec = JSON.parse(readFileSync(join(repoRoot, "spec", "control-plane.json"), "utf8"));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": status >= 400 ? "application/problem+json" : "application/json" },
  });

describe("client", () => {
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

describe("generated code", () => {
  it("matches the spec (run `npm run gen` if this fails)", () => {
    execFileSync(process.execPath, [join(nodeRoot, "scripts", "gen.mjs"), "--check"], { stdio: "pipe" });
  });

  it("types every operationId in both specs", () => {
    for (const [file, gen] of [
      ["control-plane.json", "control-plane.ts"],
      ["gateway.json", "gateway.ts"],
    ] as const) {
      const s = JSON.parse(readFileSync(join(repoRoot, "spec", file), "utf8"));
      const text = readFileSync(join(nodeRoot, "src", "generated", gen), "utf8");
      const ids = Object.values<Record<string, { operationId?: string }>>(s.paths).flatMap((p) =>
        Object.values(p).flatMap((op) => (op.operationId ? [op.operationId] : [])),
      );
      expect(ids.length).toBeGreaterThan(0);
      for (const id of ids) expect(text, id).toContain(`${id}: {`);
    }
  });

  it("exposes no plaintext value or material route", () => {
    const matching = Object.keys(spec.paths).filter((p) => /\/(value|material|plaintext)(\/|$)/.test(p) || p.startsWith("/internal/"));
    expect(VALUE_ROUTE_DENYLIST.length).toBeGreaterThan(0);
    for (const p of matching) expect(VALUE_ROUTE_DENYLIST as readonly string[], p).toContain(p);
  });

  it("does not type the material route on the client", () => {
    const c = createLocksmith({ baseUrl: "http://localhost", token: "t", fetch: async () => new Response("{}") });
    // @ts-expect-error the material route is not part of the SDK surface
    void c.GET("/internal/v1/secrets/{secret_id}/versions/{version}/material", {});
  });
});
