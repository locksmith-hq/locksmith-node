// Management client: a typed openapi-fetch client over the control-plane OpenAPI document, signed
// in with a person's access token. Nothing here logs or persists a token or a response body.
import * as openapiFetch from "openapi-fetch";
import type { Client } from "openapi-fetch";
import type { components, operations, paths } from "./generated/control-plane.js";
import { LocksmithError, errorFromBody } from "./errors.js";
import { REDACTED, definePrintedForm } from "./redact.js";

export type { components, operations, paths };

// openapi-fetch's CommonJS build sets `exports.default`; Node's CJS-from-ESM interop (used by our
// CommonJS output) then puts the whole exports object on `default`. Unwrap either shape.
type CreateClient = typeof openapiFetch.default;
const ns = openapiFetch as unknown as { default: CreateClient | { default: CreateClient } };
const createClient: CreateClient = typeof ns.default === "function" ? ns.default : ns.default.default;

/**
 * Value and key-material routes. The SDK never exposes a call to them: they are removed from the
 * client's path type, and a test checks that no route in the spec looks like one without being
 * listed here. spec/sync.py already drops `/internal` from the synced spec, so today the spec has
 * none of them; the list stays as a guard if one is ever added.
 */
export const VALUE_ROUTE_DENYLIST = ["/internal/v1/secrets/{secret_id}/versions/{version}/material"] as const;

type DeniedPath = (typeof VALUE_ROUTE_DENYLIST)[number] | Extract<keyof paths, `/internal/${string}`>;
/** The API surface an SDK user can call: every path except the denied ones. */
export type PublicPaths = Omit<paths, DeniedPath>;
export type LocksmithClient = Client<PublicPaths>;

/** A person token, or a function read on every request so a renewed token is used. */
export type TokenSource = string | (() => string | undefined | Promise<string | undefined>);

export interface LocksmithOptions {
  /** The control plane's base URL, for example https://hub.example.com. */
  baseUrl: string;
  /** The person's access token from the install's OIDC issuer. */
  token: TokenSource;
  /** Act in this team workspace (its public id, `org_...`): sent as `X-Locksmith-Org`. */
  org?: string;
  fetch?: typeof fetch;
}

/** Creates the management client. Call it with `GET`/`POST`/... and pass the result to `unwrap`. */
export function createLocksmith(opts: LocksmithOptions): LocksmithClient {
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");
  const client = createClient<PublicPaths>({ baseUrl, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  const tokenSource = opts.token;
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

/** Unwraps an openapi-fetch result: returns the data, or throws a `LocksmithError`. */
export function unwrap<T>(r: { data?: T; error?: unknown; response: Response }): T {
  if (r.error === undefined && r.data === undefined && r.response.ok) {
    // A successful empty response (204): nothing to return.
    return undefined as T;
  }
  if (r.error !== undefined || r.data === undefined) throw errorFromBody(r.response.status, r.error);
  return r.data;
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
  do {
    const page: P = await fetchPage(cursor);
    yield page;
    cursor = page.next ?? undefined;
  } while (cursor);
}

/** Like `paginate`, but yields the items of every page. */
export async function* paginateItems<T>(
  fetchPage: (cursor: string | undefined) => Promise<Page<T>>,
): AsyncGenerator<T, void, undefined> {
  for await (const page of paginate(fetchPage)) yield* page.items;
}

export { LocksmithError };
