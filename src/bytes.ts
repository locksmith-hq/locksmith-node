/** Bytes a caller gives: a string is taken as UTF-8. */
export type BytesInput = string | Uint8Array | ArrayBuffer;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

export const utf8 = (s: string): Uint8Array => encoder.encode(s);
export const fromUtf8 = (b: Uint8Array): string => decoder.decode(b);

export function toBase64(input: BytesInput): string {
  if (typeof input === "string") return Buffer.from(input, "utf8").toString("base64");
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

/** Decodes standard base64, or returns undefined: `Buffer.from` alone skips characters it does not know. */
export function fromBase64(text: unknown): Uint8Array | undefined {
  if (typeof text !== "string") return undefined;
  const buf = Buffer.from(text, "base64");
  if (buf.toString("base64").replace(/=+$/, "") !== text.replace(/=+$/, "")) return undefined;
  return new Uint8Array(buf);
}
