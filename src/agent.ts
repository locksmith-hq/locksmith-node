// Agent client: what an agent calls. It never holds a stored secret: it exchanges its enrollment
// secret (or a workload OIDC token) for a short-lived agent token, lists its grants and asks the
// gateway to relay HTTP calls with the secret injected. Hand-written on the generated types.
//
// Credentials are kept in this module's closures only, never as a property, so no printed or
// serialised form of the client can contain one.
import type { components as cp } from "./generated/control-plane.js";
import type { components as gw } from "./generated/gateway.js";
import { AwsCredentials, type AwsCredentialsRequest, type AwsCredentialsWire } from "./aws.js";
import { type BytesInput, fromBase64, fromUtf8, toBase64, utf8 } from "./bytes.js";
import { LocksmithError } from "./errors.js";
import {
  type CallOptions,
  badConfig,
  badResponse,
  baseUrlOf,
  checkTimeout,
  jsonPost,
  requestJson,
  transportError,
} from "./http.js";
import { type AgentKms, createKms } from "./kms.js";
import { REDACTED, definePrintedForm } from "./redact.js";

export type Grant = gw["schemas"]["Grant"];
export type GrantList = gw["schemas"]["GrantList"];
export type GatewayErrorBody = gw["schemas"]["Error"];
type RelayWireRequest = gw["schemas"]["RelayRequest"];
type RelayWireResponse = gw["schemas"]["RelayResponse"];
type AgentToken = cp["schemas"]["AgentToken"];
type AgentTokenRequest = cp["schemas"]["AgentTokenRequest"];
type WorkloadTokenRequest = cp["schemas"]["WorkloadTokenRequest"];

/** A value, or a function that returns a current one (called each time it is needed). */
export type Provider = string | (() => string | Promise<string>);

/** Renew a token with less than this many milliseconds left. */
export const RENEW_BEFORE_MS = 60_000;

export interface AgentClientOptions {
  /** The gateway's base URL. Defaults to `LOCKSMITH_GATEWAY_URL`. */
  gatewayUrl?: string;
  /** The control plane's base URL, for the token exchange. Defaults to `LOCKSMITH_CONTROL_PLANE_URL`. */
  controlPlaneUrl?: string;
  /** The agent's enrollment secret (`lse_...`). Defaults to `LOCKSMITH_ENROLLMENT_SECRET`. */
  enrollmentSecret?: string;
  /** Workload identity: a policy handle (`lsw_...`) and the CI/Kubernetes OIDC token, or a function that reads a fresh one. */
  workload?: { policy: string; token: Provider };
  /** An agent token minted elsewhere, or a function that returns a current one. No exchange is made. */
  token?: Provider;
  fetch?: typeof fetch;
  /** How long one call may take, in milliseconds. Default 30,000; `Infinity` for no limit. Not applied to `authorizedFetch`. */
  timeoutMs?: number;
  /** Clock, in milliseconds since the epoch; for tests. */
  now?: () => number;
}

export interface RelayRequest {
  /** The grant's `secret_id`. */
  secretId: string;
  /** The secret version to inject, usually the grant's `current_version`. */
  version: number;
  method: string;
  url: string;
  headers?: [string, string][] | Record<string, string> | Headers;
  /** A string is sent as text (`body`); bytes are sent as `body_base64`. */
  body?: BytesInput;
}

/** The upstream's answer, already redacted by the gateway. Its status is data, never an SDK error. */
export interface RelayResult {
  status: number;
  headers: [string, string][];
  body: Uint8Array;
  /** The body decoded as UTF-8. */
  text(): string;
  /** The body parsed as JSON. */
  json<T = unknown>(): T;
}

export interface AgentClient {
  /** The calling agent's unexpired grants (ids and names, never a value). */
  listGrants(opts?: CallOptions): Promise<GrantList>;
  /** Sends one HTTP request through the gateway with the grant's secret injected. */
  relay(req: RelayRequest, opts?: CallOptions): Promise<RelayResult>;
  /** Short-lived AWS credentials for a bound role or base-credential secret. */
  awsCredentials(req?: AwsCredentialsRequest, opts?: CallOptions): Promise<AwsCredentials>;
  /** Encrypt, decrypt, sign and MAC with a KMS key the agent has a grant on, without holding the key. */
  readonly kms: AgentKms;
  /** Names of the upstream MCP servers this agent may use through `${mcpUrl}/upstream/{name}`. */
  listMcpUpstreams(opts?: CallOptions): Promise<string[]>;
  /** The gateway's MCP endpoint. */
  readonly mcpUrl: string;
  /**
   * A fetch that adds the agent token, for MCP clients and other libraries that take a fetch.
   * It refuses any URL outside the gateway's origin and follows no redirect, so the token never
   * goes elsewhere.
   */
  authorizedFetch: typeof fetch;
  /**
   * Exchanges the enrollment secret or workload token now, so a bad credential fails at start-up
   * rather than on the first call. Calls made afterwards still renew the token when it is due.
   * Does nothing for a `token` given directly.
   */
  authenticate(opts?: CallOptions): Promise<void>;
  /** Forgets the current agent token. The client still works: its next call exchanges again. */
  close(): void;
}

type Credential =
  | { kind: "token"; token: Provider }
  | { kind: "workload"; policy: string; token: Provider }
  | { kind: "enrollment_secret"; secret: string };

function env(name: string): string | undefined {
  return process.env[name] || undefined;
}

/** The one credential the options give, with the enrollment secret's environment fallback. */
function credentialOf(opts: AgentClientOptions): Credential {
  const given = [opts.token, opts.workload, opts.enrollmentSecret].filter((x) => x !== undefined);
  if (given.length > 1) throw badConfig("give only one of enrollmentSecret, workload or token");
  if (opts.token !== undefined) {
    if (!opts.token) throw badConfig("token is empty");
    return { kind: "token", token: opts.token };
  }
  if (opts.workload !== undefined) {
    if (!opts.workload.policy) throw badConfig("workload.policy is empty");
    if (!opts.workload.token) throw badConfig("workload.token is empty");
    return { kind: "workload", ...opts.workload };
  }
  if (opts.enrollmentSecret === "") throw badConfig("enrollmentSecret is empty");
  const secret = opts.enrollmentSecret ?? env("LOCKSMITH_ENROLLMENT_SECRET");
  if (!secret) throw badConfig("one of enrollmentSecret, workload or token is required");
  return { kind: "enrollment_secret", secret };
}

async function resolve(p: Provider, what: string): Promise<string> {
  const value = typeof p === "function" ? await p() : p;
  if (typeof value !== "string" || !value) throw badConfig(`the ${what} function returned no token`);
  return value;
}

/** Waits for a shared promise, giving up (without cancelling it for others) when `signal` fires. */
function abandonable<T>(shared: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return shared;
  return new Promise((ok, fail) => {
    const onAbort = () => fail(signal.reason);
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    shared.then(ok, fail).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Holds the agent token: exchanges for it, renews it before it ends, shares one exchange. */
function tokenSource(credential: Credential, controlPlaneUrl: string | undefined, doFetch: typeof fetch, timeoutMs: number, now: () => number) {
  let current: { token: string; renewAt: number } | undefined;
  let inflight: Promise<string> | undefined;
  let generation = 0;

  async function exchangeRequest(): Promise<[path: string, body: AgentTokenRequest | WorkloadTokenRequest]> {
    if (credential.kind === "workload")
      return [
        "/v1/workload-tokens",
        { policy: credential.policy, token: await resolve(credential.token, "workload.token") },
      ];
    return ["/v1/agent-tokens", { enrollment_secret: (credential as { secret: string }).secret }];
  }

  async function exchange(): Promise<{ token: string; renewAt: number }> {
    const [path, body] = await exchangeRequest();
    // Counted on our own clock from before the request, so a wrong clock can't make a good token look stale.
    const sent = now();
    const t = await requestJson<Partial<AgentToken>>(doFetch, controlPlaneUrl + path, jsonPost(body), timeoutMs);
    if (typeof t.access_token !== "string" || !t.access_token) throw badResponse(200);
    const lifetime = typeof t.expires_in === "number" ? t.expires_in * 1000 : 0;
    return { token: t.access_token, renewAt: sent + lifetime - RENEW_BEFORE_MS };
  }

  function sharedExchange(): Promise<string> {
    const started = generation;
    inflight = exchange().then(
      (fresh) => {
        // After `forget`, a token still on its way serves the callers waiting for it and is not kept.
        if (started === generation) [current, inflight] = [fresh, undefined];
        return fresh.token;
      },
      (e: unknown) => {
        if (started === generation) inflight = undefined;
        throw e;
      },
    );
    return inflight;
  }

  return {
    /** The token to use now: a current one, or a new one from an exchange concurrent callers share. */
    get(signal?: AbortSignal, force = false): Promise<string> {
      if (credential.kind === "token") return abandonable(resolve(credential.token, "token"), signal);
      if (!force && current && now() < current.renewAt) return Promise.resolve(current.token);
      return abandonable(inflight ?? sharedExchange(), signal);
    },
    /** Drops a token the gateway refused, unless a newer one already took its place. */
    refused(token: string): void {
      if (current?.token === token) current = undefined;
    },
    forget(): void {
      generation++;
      current = undefined;
      inflight = undefined;
    },
  };
}

/** Creates the agent client. Nothing is sent until the first call. */
export function createAgentClient(opts: AgentClientOptions = {}): AgentClient {
  const doFetch: typeof fetch = opts.fetch ?? ((...a) => globalThis.fetch(...a));
  const timeoutMs = checkTimeout(opts.timeoutMs);
  const gatewayUrl = baseUrlOf(opts.gatewayUrl ?? env("LOCKSMITH_GATEWAY_URL"), "gatewayUrl");
  const gatewayOrigin = new URL(gatewayUrl).origin;
  const credential = credentialOf(opts);
  const controlPlaneUrl =
    credential.kind === "token" ? undefined : baseUrlOf(opts.controlPlaneUrl ?? env("LOCKSMITH_CONTROL_PLANE_URL"), "controlPlaneUrl");
  const tokens = tokenSource(credential, controlPlaneUrl, doFetch, timeoutMs, opts.now ?? Date.now);

  async function gatewayJson<T>(path: string, init: RequestInit, { signal }: CallOptions = {}): Promise<T> {
    signal?.throwIfAborted();
    const token = await tokens.get(signal);
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    try {
      return await requestJson<T>(doFetch, gatewayUrl + path, { ...init, headers }, timeoutMs, signal);
    } catch (e) {
      if (e instanceof LocksmithError && e.status === 401) tokens.refused(token);
      throw e;
    }
  }
  const get = <T>(path: string, o?: CallOptions) => gatewayJson<T>(path, { headers: { accept: "application/json" } }, o);
  const post = <T>(path: string, body: unknown, o?: CallOptions) => gatewayJson<T>(path, jsonPost(body), o);

  const authorizedFetch: typeof fetch = async (input, init) => {
    const isRequest = input instanceof Request;
    let target: URL;
    try {
      target = new URL(isRequest ? input.url : String(input), `${gatewayUrl}/`);
    } catch {
      throw badConfig("not a URL");
    }
    if (target.origin !== gatewayOrigin) throw new LocksmithError(0, { error: "foreign_origin" });
    const signal = init?.signal ?? (isRequest ? input.signal : undefined);
    const token = await tokens.get(signal ?? undefined);
    const headers = new Headers(init?.headers ?? (isRequest ? input.headers : undefined));
    headers.set("authorization", `Bearer ${token}`);
    const base = isRequest ? { method: input.method, body: input.body, ...(input.body ? { duplex: "half" } : {}) } : {};
    let res: Response;
    try {
      res = await doFetch(target.href, { ...base, ...init, signal: signal ?? null, headers, redirect: "manual" } as RequestInit);
    } catch (cause) {
      throw transportError(cause, signal);
    }
    if (res.status === 401) tokens.refused(token);
    return res;
  };

  const client: AgentClient = {
    mcpUrl: `${gatewayUrl}/mcp`,
    authorizedFetch,
    kms: createKms(post),
    async listGrants(o) {
      const list = await get<GrantList>("/v1/grants", o);
      if (!Array.isArray(list.grants)) throw badResponse(200);
      return list;
    },
    async listMcpUpstreams(o) {
      const { upstreams } = await get<gw["schemas"]["UpstreamList"]>("/v1/mcp/upstreams", o);
      if (!Array.isArray(upstreams)) throw badResponse(200);
      return upstreams;
    },
    async awsCredentials(req = {}, o) {
      const wire = await post<AwsCredentialsWire>("/v1/aws/credentials", req, o);
      if (!wire.AccessKeyId || !wire.SecretAccessKey || !wire.SessionToken || !wire.Expiration) throw badResponse(200);
      return new AwsCredentials(wire);
    },
    async relay(req, o) {
      const wire: RelayWireRequest = { secret_id: req.secretId, version: req.version, method: req.method, url: req.url };
      if (req.headers !== undefined) wire.headers = headerPairs(req.headers);
      if (typeof req.body === "string") wire.body = req.body;
      else if (req.body !== undefined) wire.body_base64 = toBase64(req.body);
      return relayResult(await post<RelayWireResponse>("/v1/relay", wire, o));
    },
    async authenticate(o) {
      if (credential.kind !== "token") await tokens.get(o?.signal, true);
    },
    close: () => tokens.forget(),
  };
  return definePrintedForm(
    client,
    () => ({ gatewayUrl, controlPlaneUrl: controlPlaneUrl ?? null, credential: `${credential.kind} ${REDACTED}` }),
    "AgentClient",
  );
}

function headerPairs(h: NonNullable<RelayRequest["headers"]>): [string, string][] {
  if (Array.isArray(h)) return h.map(([k, v]) => [k, v]);
  if (h instanceof Headers) return [...h.entries()];
  return Object.entries(h);
}

function relayResult(res: RelayWireResponse): RelayResult {
  if (typeof res.status !== "number") throw badResponse(200);
  const body = typeof res.body_base64 === "string" ? fromBase64(res.body_base64) : utf8(res.body ?? "");
  if (!body) throw badResponse(200);
  const headers = (res.headers ?? []).map((h) => [String(h[0] ?? ""), String(h[1] ?? "")] as [string, string]);
  const result: RelayResult = {
    status: res.status,
    headers,
    body,
    text: () => fromUtf8(body),
    json: <T>() => JSON.parse(fromUtf8(body)) as T,
  };
  // The body is the caller's data: printing a result shows its size only.
  return definePrintedForm(result, () => ({ status: res.status, headers, body: `<${body.length} bytes>` }), "RelayResult");
}
