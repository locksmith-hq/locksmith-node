// Agent client: what an agent calls. It never holds a stored secret: it exchanges its enrollment
// secret (or a workload OIDC token) for a short-lived agent token, lists its grants and asks the
// gateway to relay HTTP calls with the secret injected. Hand-written on the generated types.
//
// Credentials are kept in this module's closures only, never as a property, so no printed or
// serialised form of the client can contain one.
import type { components as cp } from "./generated/control-plane.js";
import type { components as gw } from "./generated/gateway.js";
import { LocksmithError, errorFromBody } from "./errors.js";
import { INSPECT, REDACTED, definePrintedForm } from "./redact.js";

export type Grant = gw["schemas"]["Grant"];
export type GrantList = gw["schemas"]["GrantList"];
export type RelayWireRequest = gw["schemas"]["RelayRequest"];
export type RelayWireResponse = gw["schemas"]["RelayResponse"];
export type AwsCredentialsRequest = gw["schemas"]["AwsCredentialsRequest"];
export type AwsCredentialsWire = gw["schemas"]["AwsCredentials"];
export type GatewayErrorBody = gw["schemas"]["Error"];
type AgentToken = cp["schemas"]["AgentToken"];
type AgentTokenRequest = cp["schemas"]["AgentTokenRequest"];
type WorkloadTokenRequest = cp["schemas"]["WorkloadTokenRequest"];

/** A value, or a function that returns a current one (called each time it is needed). */
export type Provider = string | (() => string | Promise<string>);

/** Renew a token when it is expired or expires within this many milliseconds. */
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
  body?: string | Uint8Array | ArrayBuffer;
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

/**
 * Short-lived AWS credentials. The secret key and session token are readable as properties but
 * are left out of `JSON.stringify`, `String()` and `util.inspect`; `toCredentialProcess()` gives
 * the full `credential_process` JSON on purpose.
 */
export class AwsCredentials {
  readonly Version = 1 as const;
  readonly AccessKeyId: string;
  readonly Expiration: string;
  readonly #secretAccessKey: string;
  readonly #sessionToken: string;

  constructor(wire: AwsCredentialsWire) {
    this.AccessKeyId = wire.AccessKeyId;
    this.Expiration = wire.Expiration;
    this.#secretAccessKey = wire.SecretAccessKey;
    this.#sessionToken = wire.SessionToken;
  }

  get SecretAccessKey(): string {
    return this.#secretAccessKey;
  }

  get SessionToken(): string {
    return this.#sessionToken;
  }

  /** The AWS CLI `credential_process` output, with the secret values. Write it to stdout, nowhere else. */
  toCredentialProcess(): string {
    return JSON.stringify({
      Version: 1,
      AccessKeyId: this.AccessKeyId,
      SecretAccessKey: this.#secretAccessKey,
      SessionToken: this.#sessionToken,
      Expiration: this.Expiration,
    });
  }

  toJSON(): Record<string, unknown> {
    return {
      Version: 1,
      AccessKeyId: this.AccessKeyId,
      SecretAccessKey: REDACTED,
      SessionToken: REDACTED,
      Expiration: this.Expiration,
    };
  }

  toString(): string {
    return `AwsCredentials ${JSON.stringify(this.toJSON())}`;
  }

  [INSPECT](): string {
    return this.toString();
  }
}

export interface AgentClient {
  /** The calling agent's unexpired grants (ids and names, never a value). */
  listGrants(): Promise<GrantList>;
  /** Sends one HTTP request through the gateway with the grant's secret injected. */
  relay(req: RelayRequest): Promise<RelayResult>;
  /** Short-lived AWS credentials for a bound role or base-credential secret. */
  awsCredentials(req?: AwsCredentialsRequest): Promise<AwsCredentials>;
  /** Names of the upstream MCP servers this agent may use through `${mcpUrl}/upstream/{name}`. */
  listMcpUpstreams(): Promise<string[]>;
  /** The gateway's MCP endpoint. */
  readonly mcpUrl: string;
  /**
   * A fetch that adds the agent token, for MCP clients and other libraries that take a fetch.
   * It refuses any URL outside the gateway's origin, so the token never goes elsewhere.
   */
  authorizedFetch: typeof fetch;
  /**
   * Exchanges the enrollment secret or workload token now, so a bad credential fails at start-up
   * rather than on the first call. Calls made afterwards still renew the token when it is due.
   * Does nothing for a `token` given directly.
   */
  authenticate(): Promise<void>;
  /** Forgets the current agent token. */
  close(): void;
}

function env(name: string): string | undefined {
  const v = typeof process !== "undefined" ? process.env?.[name] : undefined;
  return v ? v : undefined;
}

function trimUrl(u: string): string {
  return u.replace(/\/+$/, "");
}

function badConfig(what: string): LocksmithError {
  return new LocksmithError(0, { error: "bad_config", problem: { title: what } });
}

function resolve(p: Provider): Promise<string> {
  return Promise.resolve(typeof p === "function" ? p() : p);
}

const textDecoder = new TextDecoder("utf-8");
const textEncoder = new TextEncoder();

/** Creates the agent client. Nothing is sent until the first call. */
export function createAgentClient(opts: AgentClientOptions = {}): AgentClient {
  const doFetch: typeof fetch = opts.fetch ?? ((...a) => globalThis.fetch(...a));
  const now = opts.now ?? Date.now;
  const gatewayRaw = opts.gatewayUrl ?? env("LOCKSMITH_GATEWAY_URL");
  if (!gatewayRaw) throw badConfig("gatewayUrl is required");
  const gatewayUrl = trimUrl(gatewayRaw);
  let gatewayOrigin: string;
  try {
    gatewayOrigin = new URL(gatewayUrl).origin;
  } catch {
    throw badConfig("gatewayUrl is not a URL");
  }

  const staticToken = opts.token;
  const workload = opts.workload;
  const enrollment = staticToken || workload ? undefined : (opts.enrollmentSecret ?? env("LOCKSMITH_ENROLLMENT_SECRET"));
  const sources = [staticToken, workload, enrollment].filter((x) => x !== undefined).length;
  if (sources === 0) throw badConfig("one of enrollmentSecret, workload or token is required");
  if ([opts.token, opts.workload, opts.enrollmentSecret].filter((x) => x !== undefined).length > 1)
    throw badConfig("give only one of enrollmentSecret, workload or token");
  const cpRaw = opts.controlPlaneUrl ?? env("LOCKSMITH_CONTROL_PLANE_URL");
  if (!staticToken && !cpRaw) throw badConfig("controlPlaneUrl is required for a token exchange");
  const controlPlaneUrl = cpRaw ? trimUrl(cpRaw) : undefined;
  const credentialKind = staticToken ? "token" : workload ? "workload" : "enrollment_secret";

  let token: string | undefined;
  let expiresAt = 0;
  let inflight: Promise<string> | undefined;

  async function post(url: string, body: unknown): Promise<Response> {
    try {
      return await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
      });
    } catch (cause) {
      throw new LocksmithError(0, { error: "transport", cause });
    }
  }

  async function exchange(): Promise<string> {
    let res: Response;
    if (workload) {
      const req: WorkloadTokenRequest = { policy: workload.policy, token: await resolve(workload.token) };
      res = await post(`${controlPlaneUrl}/v1/workload-tokens`, req);
    } else {
      const req: AgentTokenRequest = { enrollment_secret: enrollment as string };
      res = await post(`${controlPlaneUrl}/v1/agent-tokens`, req);
    }
    const body = await readJson(res);
    if (!res.ok) throw errorFromBody(res.status, body);
    const t = body as Partial<AgentToken> | undefined;
    if (!t || typeof t.access_token !== "string") throw new LocksmithError(res.status, { error: "bad_response" });
    const exp = Date.parse(t.expires_at ?? "");
    expiresAt = Number.isNaN(exp) ? now() + (typeof t.expires_in === "number" ? t.expires_in * 1000 : 0) : exp;
    token = t.access_token;
    return token;
  }

  /** The current agent token: exchanged before a call when missing, expired or within 60 s of expiry; one exchange for concurrent callers. */
  function currentToken(force = false): Promise<string> {
    if (staticToken !== undefined) return resolve(staticToken);
    if (!force && token && now() < expiresAt - RENEW_BEFORE_MS) return Promise.resolve(token);
    inflight ??= exchange().finally(() => {
      inflight = undefined;
    });
    return inflight;
  }

  async function gatewayFetch(pathOrUrl: string, init: RequestInit = {}): Promise<Response> {
    let target: URL;
    try {
      target = new URL(pathOrUrl, gatewayUrl + "/");
    } catch {
      throw badConfig("not a URL");
    }
    if (target.origin !== gatewayOrigin) throw new LocksmithError(0, { error: "foreign_origin" });
    const t = await currentToken();
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${t}`);
    try {
      return await doFetch(target.href, { ...init, headers });
    } catch (cause) {
      throw new LocksmithError(0, { error: "transport", cause });
    }
  }

  async function gatewayJson<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await gatewayFetch(gatewayUrl + path, init);
    const body = await readJson(res);
    if (!res.ok) throw errorFromBody(res.status, body);
    if (body === undefined) throw new LocksmithError(res.status, { error: "bad_response" });
    return body as T;
  }

  const authorizedFetch: typeof fetch = (input, init) => {
    if (typeof Request !== "undefined" && input instanceof Request) {
      const merged = { method: input.method, headers: input.headers, body: input.body, duplex: "half", ...init } as RequestInit;
      return gatewayFetch(input.url, merged);
    }
    return gatewayFetch(String(input), init);
  };

  const client: AgentClient = {
    mcpUrl: `${gatewayUrl}/mcp`,
    authorizedFetch,
    listGrants() {
      return gatewayJson<GrantList>("/v1/grants");
    },
    async listMcpUpstreams() {
      const body = await gatewayJson<gw["schemas"]["UpstreamList"]>("/v1/mcp/upstreams");
      return body.upstreams;
    },
    async awsCredentials(req = {}) {
      const wire = await gatewayJson<AwsCredentialsWire>("/v1/aws/credentials", jsonInit(req));
      return new AwsCredentials(wire);
    },
    async relay(req) {
      const wire: RelayWireRequest = {
        secret_id: req.secretId,
        version: req.version,
        method: req.method,
        url: req.url,
      };
      if (req.headers !== undefined) wire.headers = headerPairs(req.headers);
      if (typeof req.body === "string") wire.body = req.body;
      else if (req.body !== undefined) wire.body_base64 = toBase64(req.body);
      const res = await gatewayJson<RelayWireResponse>("/v1/relay", jsonInit(wire));
      return relayResult(res);
    },
    async authenticate() {
      if (staticToken !== undefined) return;
      await currentToken(true);
    },
    close() {
      token = undefined;
      expiresAt = 0;
    },
  };
  return definePrintedForm(
    client,
    () => ({ gatewayUrl, controlPlaneUrl: controlPlaneUrl ?? null, credential: `${credentialKind} ${REDACTED}` }),
    "AgentClient",
  );
}

function jsonInit(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) };
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => "");
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function headerPairs(h: NonNullable<RelayRequest["headers"]>): [string, string][] {
  if (Array.isArray(h)) return h.map(([k, v]) => [k, v]);
  if (typeof Headers !== "undefined" && h instanceof Headers) return [...h.entries()];
  return Object.entries(h as Record<string, string>);
}

function toBase64(b: Uint8Array | ArrayBuffer): string {
  const bytes = b instanceof Uint8Array ? b : new Uint8Array(b);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

function relayResult(res: RelayWireResponse): RelayResult {
  let body: Uint8Array;
  if (typeof res.body_base64 === "string") body = new Uint8Array(Buffer.from(res.body_base64, "base64"));
  else body = textEncoder.encode(res.body ?? "");
  return {
    status: res.status,
    headers: (res.headers ?? []).map((h) => [String(h[0] ?? ""), String(h[1] ?? "")] as [string, string]),
    body,
    text: () => textDecoder.decode(body),
    json: <T>() => JSON.parse(textDecoder.decode(body)) as T,
  };
}
