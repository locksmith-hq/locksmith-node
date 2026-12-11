// @locksmith/sdk: the management client (generated from spec/control-plane.json) and the agent
// client (hand-written on spec/gateway.json and the control plane's token exchanges).
export {
  createLocksmith,
  unwrap,
  paginate,
  paginateItems,
  VALUE_ROUTE_DENYLIST,
  type LocksmithClient,
  type LocksmithOptions,
  type PublicPaths,
  type TokenSource,
  type Page,
  type paths,
  type components,
  type operations,
} from "./management.js";
export {
  createAgentClient,
  AwsCredentials,
  RENEW_BEFORE_MS,
  type AgentClient,
  type AgentClientOptions,
  type Provider,
  type RelayRequest,
  type RelayResult,
  type Grant,
  type GrantList,
  type AwsCredentialsRequest,
  type AwsCredentialsWire,
  type GatewayErrorBody,
  type RelayWireRequest,
  type RelayWireResponse,
} from "./agent.js";
export { LocksmithError, type ProblemFields, type LocksmithErrorInit } from "./errors.js";
export type { paths as GatewayPaths, components as GatewayComponents } from "./generated/gateway.js";
