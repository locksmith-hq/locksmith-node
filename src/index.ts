// @locksmith/sdk: the management client (generated from spec/control-plane.json) and the agent
// client (hand-written on spec/gateway.json and the control plane's token exchanges).
export {
  createLocksmith,
  unwrap,
  paginate,
  paginateItems,
  type LocksmithClient,
  type LocksmithOptions,
  type TokenSource,
  type Page,
  type paths,
  type components,
  type operations,
} from "./management.js";
export {
  createAgentClient,
  RENEW_BEFORE_MS,
  type AgentClient,
  type AgentClientOptions,
  type Provider,
  type RelayRequest,
  type RelayResult,
  type Grant,
  type GrantList,
  type GatewayErrorBody,
} from "./agent.js";
export { AwsCredentials, type AwsCredentialsRequest } from "./aws.js";
export { KmsDataKey, KmsPlaintext, type AgentKms, type KmsCiphertext, type KmsContext } from "./kms.js";
export type { BytesInput } from "./bytes.js";
export { DEFAULT_TIMEOUT_MS, type CallOptions } from "./http.js";
export { LocksmithError, type ProblemFields, type LocksmithErrorInit } from "./errors.js";
export type { paths as GatewayPaths, components as GatewayComponents } from "./generated/gateway.js";
