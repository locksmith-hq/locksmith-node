import type { components } from "./generated/gateway.js";
import { INSPECT, REDACTED } from "./redact.js";

export type AwsCredentialsRequest = components["schemas"]["AwsCredentialsRequest"];
export type AwsCredentialsWire = components["schemas"]["AwsCredentials"];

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
    return JSON.stringify(this.#document(this.#secretAccessKey, this.#sessionToken));
  }

  toJSON(): Record<string, unknown> {
    return this.#document(REDACTED, REDACTED);
  }

  toString(): string {
    return `AwsCredentials ${JSON.stringify(this)}`;
  }

  [INSPECT](): string {
    return this.toString();
  }

  #document(SecretAccessKey: string, SessionToken: string): Record<string, unknown> {
    return { Version: 1, AccessKeyId: this.AccessKeyId, SecretAccessKey, SessionToken, Expiration: this.Expiration };
  }
}
