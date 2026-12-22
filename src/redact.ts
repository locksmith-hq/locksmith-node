// Redaction helpers. Credentials live only in closures or #private fields, which neither
// util.inspect, JSON.stringify, Object.keys nor a spread can reach; objects that carry one also
// define toString/toJSON/inspect so their printed form says what they are without the value.

import { SENSITIVE_FIELDS } from "./generated/sensitive.js";

/** Node's util.inspect hook, by its registered symbol, so the SDK does not import node:util. */
export const INSPECT = Symbol.for("nodejs.util.inspect.custom");

export const REDACTED = "[REDACTED]";

const sensitive: ReadonlySet<string> = new Set(SENSITIVE_FIELDS);

/**
 * Makes `util.inspect` (and so `console.log`) show the credential fields of an API response as
 * redacted, at any depth. The data itself is unchanged, and `JSON.stringify` still writes it all.
 */
export function hideCredentials<T>(value: T): T {
  if (Array.isArray(value)) value.forEach(hideCredentials);
  else if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    Object.values(value).forEach(hideCredentials);
    if (Object.entries(value).some(([k, v]) => sensitive.has(k) && v !== null)) {
      Object.defineProperty(value, INSPECT, { value: printedFields, enumerable: false });
    }
  }
  return value;
}

function printedFields(this: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(this).map(([k, v]) => [k, sensitive.has(k) && v !== null ? REDACTED : v]));
}

/** Gives `target` a fixed printed form for String(), JSON.stringify and util.inspect. */
export function definePrintedForm<T extends object>(target: T, describe: () => Record<string, unknown>, name: string): T {
  const text = () => `${name} ${JSON.stringify(describe())}`;
  Object.defineProperties(target, {
    toString: { value: text, enumerable: false },
    toJSON: { value: describe, enumerable: false },
    [INSPECT]: { value: text, enumerable: false },
  });
  return target;
}
