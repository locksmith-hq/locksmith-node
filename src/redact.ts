// Redaction helpers. Credentials live only in closures or #private fields, which neither
// util.inspect, JSON.stringify, Object.keys nor a spread can reach; objects that carry one also
// define toString/toJSON/inspect so their printed form says what they are without the value.

/** Node's util.inspect hook, by its registered symbol, so the SDK does not import node:util. */
export const INSPECT = Symbol.for("nodejs.util.inspect.custom");

export const REDACTED = "[REDACTED]";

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
