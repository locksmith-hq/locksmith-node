// Management client: a typed openapi-fetch client over the control-plane OpenAPI document, signed
// in with an API key or a person's access token. Nothing here logs or persists a token or a response body.
import * as openapiFetch from "openapi-fetch";
import type { Client } from "openapi-fetch";
import type { components, operations, paths } from "./generated/control-plane.js";
import { errorFromBody } from "./errors.js";
import { badConfig, badResponse, baseUrlOf, checkSegment, checkTimeout, withDeadline } from "./http.js";
import { REDACTED, definePrintedForm, hideCredentials } from "./redact.js";

export type { components, operations, paths };

// openapi-fetch's CommonJS build sets `exports.default`; Node's CJS-from-ESM interop (used by our
// CommonJS output) then puts the whole exports object on `default`. Unwrap either shape.
type CreateClient = typeof openapiFetch.default;
const ns = openapiFetch as unknown as { default: CreateClient | { default: CreateClient } };
const createClient: CreateClient = typeof ns.default === "function" ? ns.default : ns.default.default;
const { defaultPathSerializer } =
  typeof ns.default === "function" ? openapiFetch : (ns.default as unknown as typeof openapiFetch);

export type LocksmithClient = Client<paths>;

/** An API key or a person token, or a function read on every request so a renewed token is used. */
export type TokenSource = string | (() => string | undefined | Promise<string | undefined>);

export interface LocksmithOptions {
  /** The control plane's base URL, for example https://hub.example.com. */
  baseUrl: string;
  /**
   * An API key, or a person's access token from the install's OIDC issuer. Left out, the API key in
   * the `LOCKSMITH_API_KEY` environment variable is used.
   */
  token?: TokenSource;
  /** Act in this team workspace (its public id, `org_...`): sent as `X-Locksmith-Org`. */
  org?: string;
  fetch?: typeof fetch;
  /** How long one call may take, in milliseconds. Default 30,000; `Infinity` for no limit. */
  timeoutMs?: number;
}

/** Creates the management client. Call it with `GET`/`POST`/... and pass the result to `unwrap`. */
export function createLocksmith(opts: LocksmithOptions): LocksmithClient {
  const baseUrl = baseUrlOf(opts.baseUrl, "baseUrl");
  const tokenSource = opts.token ?? (globalThis.process?.env.LOCKSMITH_API_KEY || undefined);
  if (tokenSource === undefined) throw badConfig("token is missing: pass it, or set LOCKSMITH_API_KEY");
  if (!tokenSource) throw badConfig("token is empty");
  const timeoutMs = checkTimeout(opts.timeoutMs);
  const doFetch: typeof fetch = opts.fetch ?? ((...a) => globalThis.fetch(...a));
  const client = createClient<paths>({
    baseUrl,
    // Neither API redirects, and following one would hand the token to another address.
    redirect: "manual",
    pathSerializer: (path, params) => {
      for (const value of Object.values(params)) checkSegment(value);
      return defaultPathSerializer(path, params);
    },
    fetch: (request: Request) =>
      withDeadline(timeoutMs, request.signal, async (signal) => {
        const res = await doFetch(request, { signal });
        // Read here, so the deadline covers the body too.
        const body = await res.arrayBuffer();
        return new Response(body.byteLength ? body : null, res);
      }),
  });
  const org = opts.org;
  client.use({
    async onRequest({ request }) {
      const token = typeof tokenSource === "function" ? await tokenSource() : tokenSource;
      if (token) request.headers.set("authorization", `Bearer ${token}`);
      if (org) request.headers.set("x-locksmith-org", org);
      return request;
    },
  });
  return definePrintedForm(client, () => ({ baseUrl, org: org ?? null, token: REDACTED }), "LocksmithClient");
}

/**
 * Unwraps an openapi-fetch result: returns the data, or throws a `LocksmithError`. Data that carries
 * a one-time credential (an enrollment secret, an invite token) reads and serialises as it came, but
 * `console.log` and `util.inspect` show the credential as `[REDACTED]`.
 */
export function unwrap<T>(r: { data?: T; error?: unknown; response: Response }): T {
  if (r.error === undefined && r.data === undefined && r.response.ok) {
    // A successful empty response (204): nothing to return.
    return undefined as T;
  }
  if (r.error !== undefined || r.data === undefined) throw errorFromBody(r.response.status, r.error);
  return hideCredentials(r.data);
}

/** One page of a list call: `{ items, next }`. */
export interface Page<T> {
  items: T[];
  next?: string | null;
}

/**
 * Follows `next` cursors, yielding each page until none remains. `fetchPage` gets `undefined`
 * for the first page, so it can be passed straight into the `cursor` query parameter.
 *
 *     for await (const page of paginate((cursor) => ls.GET("/v1/agents", { params: { query: { cursor, limit: 50 } } }).then(unwrap)))
 */
export async function* paginate<P extends { next?: string | null }>(
  fetchPage: (cursor: string | undefined) => Promise<P>,
): AsyncGenerator<P, void, undefined> {
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page: P = await fetchPage(cursor);
    yield page;
    // A server that hands back a cursor it already gave would loop forever.
    if (page.next && seen.has(page.next)) throw badResponse(200);
    if (page.next) seen.add(page.next);
    cursor = page.next ?? undefined;
  } while (cursor);
}

/** Like `paginate`, but yields the items of every page. */
export async function* paginateItems<T>(
  fetchPage: (cursor: string | undefined) => Promise<Page<T>>,
): AsyncGenerator<T, void, undefined> {
  for await (const page of paginate(fetchPage)) yield* page.items;
}
