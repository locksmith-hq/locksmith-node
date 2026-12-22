// The transport both clients share: a timeout, no redirects, and failures as LocksmithError.
import { LocksmithError, errorFromBody } from "./errors.js";

/** How long a call may take, unless `timeoutMs` says otherwise. */
export const DEFAULT_TIMEOUT_MS = 30_000;

export interface CallOptions {
  /** Cancels this call; it then rejects with the signal's reason, as `fetch` does. */
  signal?: AbortSignal;
}

/** Checks a client's base URL and drops trailing slashes. */
export function baseUrlOf(value: string | undefined, name: string): string {
  if (!value) throw badConfig(`${name} is required`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw badConfig(`${name} is not a URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw badConfig(`${name} must be an http(s) URL`);
  return value.replace(/\/+$/, "");
}

export function badConfig(title: string): LocksmithError {
  return new LocksmithError(0, { error: "bad_config", problem: { title } });
}

/** Refuses an id that is no path segment: `fetch` would resolve "..", and the call reach another resource. */
export function checkSegment(id: unknown): void {
  if (["", ".", ".."].includes(String(id ?? ""))) throw badConfig('an id must not be empty, "." or ".."');
}

export function checkTimeout(timeoutMs: number | undefined): number {
  const ms = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!(ms > 0)) throw badConfig("timeoutMs must be positive");
  return ms;
}

/**
 * Runs `call` with a signal that fires after `timeoutMs` or when the caller's does, and turns what it
 * throws into the SDK's error. The timer is our own: an `AbortSignal.timeout` that only a request
 * refers to can be garbage-collected before it fires.
 */
export async function withDeadline<T>(
  timeoutMs: number,
  callerSignal: AbortSignal | null | undefined,
  call: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const onAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) onAbort();
  callerSignal?.addEventListener("abort", onAbort, { once: true });
  const timedOut = () => controller.abort(new DOMException("the call took too long", "TimeoutError"));
  const timer = Number.isFinite(timeoutMs) ? setTimeout(timedOut, timeoutMs) : undefined;
  try {
    return await call(controller.signal);
  } catch (cause) {
    throw transportError(cause, callerSignal);
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onAbort);
  }
}

/** Turns what `fetch` or a body read threw into the SDK's error; a caller's own abort passes through. */
export function transportError(cause: unknown, callerSignal?: AbortSignal | null): unknown {
  if (callerSignal?.aborted) return callerSignal.reason;
  if (cause instanceof LocksmithError) return cause;
  const timedOut = cause instanceof Error && cause.name === "TimeoutError";
  return new LocksmithError(0, { error: timedOut ? "timeout" : "transport", cause });
}

/**
 * Sends a request and returns its JSON body, or throws. Redirects are never followed: neither API
 * redirects, and following one would hand a credential to another address.
 */
export async function requestJson<T>(
  doFetch: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  callerSignal?: AbortSignal,
): Promise<T> {
  const [res, text] = await withDeadline(timeoutMs, callerSignal, async (signal) => {
    const r = await doFetch(url, { ...init, redirect: "manual", signal });
    return [r, await r.text()] as const;
  });
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    // Not JSON. The status describes an error; a success is a bad response.
  }
  if (!res.ok) throw errorFromBody(res.status, body);
  if (typeof body !== "object" || body === null) throw badResponse(res.status);
  return body as T;
}

export function badResponse(status: number): LocksmithError {
  return new LocksmithError(status, { error: "bad_response" });
}

export function jsonPost(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  };
}
