// KMS operations an agent runs with a key it has a grant on. The key never leaves Locksmith.
import type { components } from "./generated/gateway.js";
import { type BytesInput, fromBase64, toBase64 } from "./bytes.js";
import { type CallOptions, badConfig, badResponse } from "./http.js";
import { INSPECT, REDACTED } from "./redact.js";

type WireRequest = components["schemas"]["KmsRequest"];
type WireResult = components["schemas"]["KmsResult"];
type Operation =
  | "encrypt"
  | "decrypt"
  | "re_encrypt"
  | "generate_data_key"
  | "sign"
  | "verify"
  | "generate_mac"
  | "verify_mac";

export interface KmsContext {
  /** Encryption context: bound to the ciphertext, and needed again to decrypt it. */
  context?: BytesInput;
}

export interface KmsCiphertext {
  ciphertext: Uint8Array;
  keyVersion: number | undefined;
}

/** A result that holds a plaintext: readable as a property, left out of every printed form. */
export class KmsPlaintext {
  readonly keyVersion: number | undefined;
  readonly #plaintext: Uint8Array;

  constructor(plaintext: Uint8Array, keyVersion: number | undefined) {
    this.#plaintext = plaintext;
    this.keyVersion = keyVersion;
  }

  get plaintext(): Uint8Array {
    return this.#plaintext;
  }

  toJSON(): Record<string, unknown> {
    return { ...(this as Record<string, unknown>), plaintext: REDACTED };
  }

  toString(): string {
    return `${this.constructor.name} { plaintext: ${REDACTED}, keyVersion: ${this.keyVersion} }`;
  }

  [INSPECT](): string {
    return this.toString();
  }
}

/** A new data key: use `plaintext` to encrypt locally, drop it, and keep `ciphertext` to decrypt it later. */
export class KmsDataKey extends KmsPlaintext {
  readonly ciphertext: Uint8Array;

  constructor(plaintext: Uint8Array, ciphertext: Uint8Array, keyVersion: number | undefined) {
    super(plaintext, keyVersion);
    this.ciphertext = ciphertext;
  }
}

/** Each method takes the key's id or public id (`kms_...`). A string input is taken as UTF-8. */
export interface AgentKms {
  encrypt(key: string, req: KmsContext & { plaintext: BytesInput }, opts?: CallOptions): Promise<KmsCiphertext>;
  decrypt(key: string, req: KmsContext & { ciphertext: BytesInput }, opts?: CallOptions): Promise<KmsPlaintext>;
  /** Encrypts again under the key's newest version, and under `newContext` when it is given. */
  reEncrypt(
    key: string,
    req: KmsContext & { ciphertext: BytesInput; newContext?: BytesInput },
    opts?: CallOptions,
  ): Promise<KmsCiphertext & { sourceKeyVersion: number | undefined }>;
  generateDataKey(key: string, req?: KmsContext, opts?: CallOptions): Promise<KmsDataKey>;
  sign(
    key: string,
    req: { message: BytesInput },
    opts?: CallOptions,
  ): Promise<{ signature: Uint8Array; keyVersion: number | undefined }>;
  /** Whether the signature checks out: `valid: false` is a result, not an error. */
  verify(
    key: string,
    req: { message: BytesInput; signature: BytesInput },
    opts?: CallOptions,
  ): Promise<{ valid: boolean; keyVersion: number | undefined }>;
  generateMac(
    key: string,
    req: { message: BytesInput },
    opts?: CallOptions,
  ): Promise<{ mac: Uint8Array; keyVersion: number | undefined }>;
  verifyMac(
    key: string,
    req: { message: BytesInput; mac: BytesInput },
    opts?: CallOptions,
  ): Promise<{ valid: boolean; keyVersion: number | undefined }>;
}

/** Builds the KMS calls on a function that posts JSON to a gateway path. */
export function createKms(post: (path: string, body: unknown, opts?: CallOptions) => Promise<unknown>): AgentKms {
  async function run(key: string, op: Operation, input: Partial<Record<keyof WireRequest, BytesInput>>, opts?: CallOptions) {
    if (!key) throw badConfig("a KMS key id is required");
    const body: WireRequest = {};
    for (const [name, value] of Object.entries(input)) {
      if (value !== undefined) body[name as keyof WireRequest] = toBase64(value);
    }
    return (await post(`/v1/kms/keys/${encodeURIComponent(key)}/${op}`, body, opts)) as WireResult;
  }

  return {
    async encrypt(key, { plaintext, context }, opts) {
      const r = await run(key, "encrypt", { plaintext, context }, opts);
      return { ciphertext: bytes(r.ciphertext), keyVersion: version(r) };
    },
    async decrypt(key, { ciphertext, context }, opts) {
      const r = await run(key, "decrypt", { ciphertext, context }, opts);
      return new KmsPlaintext(bytes(r.plaintext), version(r));
    },
    async reEncrypt(key, { ciphertext, context, newContext }, opts) {
      const r = await run(key, "re_encrypt", { ciphertext, context, new_context: newContext }, opts);
      return {
        ciphertext: bytes(r.ciphertext),
        keyVersion: version(r),
        sourceKeyVersion: r.source_key_version ?? undefined,
      };
    },
    async generateDataKey(key, { context } = {}, opts) {
      const r = await run(key, "generate_data_key", { context }, opts);
      return new KmsDataKey(bytes(r.plaintext), bytes(r.ciphertext), version(r));
    },
    async sign(key, { message }, opts) {
      const r = await run(key, "sign", { message }, opts);
      return { signature: bytes(r.signature), keyVersion: version(r) };
    },
    async verify(key, { message, signature }, opts) {
      const r = await run(key, "verify", { message, signature }, opts);
      return { valid: valid(r), keyVersion: version(r) };
    },
    async generateMac(key, { message }, opts) {
      const r = await run(key, "generate_mac", { message }, opts);
      return { mac: bytes(r.mac), keyVersion: version(r) };
    },
    async verifyMac(key, { message, mac }, opts) {
      const r = await run(key, "verify_mac", { message, mac }, opts);
      return { valid: valid(r), keyVersion: version(r) };
    },
  };
}

const version = (r: WireResult): number | undefined => r.key_version ?? undefined;

function bytes(field: string | undefined): Uint8Array {
  const b = fromBase64(field);
  if (!b) throw badResponse(200);
  return b;
}

/** Never guesses: a missing `valid` is a bad response, not a failed check. */
function valid(r: WireResult): boolean {
  if (typeof r.valid !== "boolean") throw badResponse(200);
  return r.valid;
}
