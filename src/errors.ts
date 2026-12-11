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
  /** The gateway's fixed error slug (`no_grant`, `unauthenticated`, ...), or `transport` / `bad_response` / `bad_config` from the SDK. */
  error?: string;
  /** The gateway's request id, for support. */
  requestId?: string;
  cause?: unknown;
}

/**
 * Every failure the SDK raises. `status` is the HTTP status (0 when no response arrived).
 * Control-plane problems carry `title` and `detail`; gateway errors carry `error` and `requestId`.
 * The message is built only from those fields, never from a request, header or token.
 */
export class LocksmithError extends Error {
  readonly status: number;
  readonly problem: ProblemFields;
  readonly title: string | undefined;
  readonly detail: string | undefined;
  readonly error: string | undefined;
  readonly requestId: string | undefined;

  constructor(status: number, init: LocksmithErrorInit | ProblemFields = {}) {
    // Accept the 0.0.x signature `new LocksmithError(status, problem)` too.
    const i: LocksmithErrorInit =
      "problem" in init || "error" in init || "requestId" in init || "cause" in init
        ? (init as LocksmithErrorInit)
        : { problem: init as ProblemFields };
    const problem = i.problem ?? {};
    const title = typeof problem.title === "string" ? problem.title : undefined;
    const detail = typeof problem.detail === "string" ? problem.detail : undefined;
    super(messageOf(status, title, detail, i.error, i.requestId), i.cause === undefined ? undefined : { cause: i.cause });
    this.name = "LocksmithError";
    this.status = status;
    this.problem = problem;
    this.title = title;
    this.detail = detail;
    this.error = i.error;
    this.requestId = i.requestId;
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      message: this.message,
      status: this.status,
      title: this.title,
      detail: this.detail,
      error: this.error,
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
  const problem: ProblemFields = {};
  for (const k of ["type", "title", "status", "detail"] as const) if (k in b) problem[k] = b[k] as never;
  return new LocksmithError(status, { problem, error, requestId });
}
