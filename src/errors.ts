import { INSPECT } from "./redact.js";

/** RFC 9457 problem details as the control plane returns them. */
export interface ProblemFields {
  type?: string;
  title?: string;
  status?: number;
  detail?: string | null;
  [k: string]: unknown;
}

export interface LocksmithErrorInit {
  /** Problem fields from a control-plane problem+json body. */
  problem?: ProblemFields;
  /**
   * The gateway's fixed error slug (`no_grant`, `unauthenticated`, ...), or the SDK's own: `transport`, `timeout`,
   * `bad_response`, `bad_config` or `foreign_origin`.
   */
  error?: string;
  /** For the gateway's `bad_request`: which check failed. */
  reason?: string;
  /** The gateway's request id, for support. */
  requestId?: string;
  cause?: unknown;
}

/**
 * Every failure the SDK raises. `status` is the HTTP status (0 when no response arrived).
 * Control-plane problems carry `title` and `detail`; gateway errors carry `error`, `requestId`, `detail` when the
 * gateway explains the refusal (which addresses the secret is bound to, for example) and, for a `bad_request`, `reason`.
 * The message is built only from those fields, never from a request, header or token.
 */
export class LocksmithError extends Error {
  readonly status: number;
  readonly problem: ProblemFields;
  readonly title: string | undefined;
  readonly detail: string | undefined;
  readonly error: string | undefined;
  readonly requestId: string | undefined;

  readonly reason: string | undefined;

  constructor(status: number, init: LocksmithErrorInit = {}) {
    const problem = init.problem ?? {};
    const title = typeof problem.title === "string" ? problem.title : undefined;
    const detail = typeof problem.detail === "string" ? problem.detail : undefined;
    const slug = init.error && init.reason ? `${init.error} (${init.reason})` : init.error;
    super(messageOf(status, title, detail, slug, init.requestId), init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "LocksmithError";
    this.status = status;
    this.problem = problem;
    this.title = title;
    this.detail = detail;
    this.error = init.error;
    this.reason = init.reason;
    this.requestId = init.requestId;
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      message: this.message,
      status: this.status,
      title: this.title,
      detail: this.detail,
      error: this.error,
      reason: this.reason,
      requestId: this.requestId,
    };
  }

  [INSPECT](): string {
    return this.stack ?? `${this.name}: ${this.message}`;
  }
}

function messageOf(status: number, title?: string, detail?: string, error?: string, requestId?: string): string {
  const parts: string[] = [];
  if (error) parts.push(error);
  if (title) parts.push(title);
  if (detail && detail !== title) parts.push(detail);
  let msg = parts.length ? parts.join(": ") : "request failed";
  const extra = [status ? `status ${status}` : undefined, requestId ? `request ${requestId}` : undefined].filter(Boolean);
  if (extra.length) msg += ` (${extra.join(", ")})`;
  return msg;
}

/** Builds the error for a non-2xx response from either API, from the parsed body. */
export function errorFromBody(status: number, body: unknown): LocksmithError {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const error = typeof b.error === "string" ? b.error : undefined;
  const requestId = typeof b.request_id === "string" ? b.request_id : undefined;
  const reason = typeof b.reason === "string" ? b.reason : undefined;
  const problem: ProblemFields = {};
  for (const k of ["type", "title", "status", "detail"] as const) if (k in b) problem[k] = b[k] as never;
  // The gateway calls its explanation `message`.
  if (typeof problem.detail !== "string" && error && typeof b.message === "string") problem.detail = b.message;
  return new LocksmithError(status, { problem, error, reason, requestId });
}
