# Changelog

## Unreleased (0.1.0-beta.1)

First version in its own repository, moved from `locksmith-sdks` with its history.

### Added

- `agent.kms`: encrypt, decrypt, re-encrypt, data keys, sign, verify and MACs with a KMS key the agent has a grant on.
- The management client covers the whole current API (229 operations).
- `timeoutMs` on both clients (30 seconds by default) and an `AbortSignal` per agent call.
- `LocksmithError.reason`, and the slugs `timeout` and `foreign_origin`.
- `unwrap` hides one-time credentials (an enrollment secret, an invite token) from `console.log`.
- `LocksmithError.detail` and the error's text say why the gateway refused a call, when it explains it.
- `createLocksmith` signs in with an API key: pass it as `token`, or leave `token` out and set `LOCKSMITH_API_KEY`.

### Fixed

- A token's life is counted from `expires_in` on the local clock, so a wrong system clock no longer causes an exchange
  before every call or the use of a dead token.
- After the gateway refuses a token with 401, the next call exchanges again instead of failing until the token expires.
- Redirects are never followed: a 307 would have posted the enrollment secret to another address.
- An empty token or enrollment secret is refused when the client is made, not sent as `Bearer `.
- `close()` during an exchange no longer keeps the token that arrives afterwards.
- A connection lost while reading a body is a `transport` error, not `bad_response`; invalid base64 is refused.
- `authorizedFetch` honours the signal of a `Request` it is given.
- Management network failures are `LocksmithError`s too.
- `paginate` raises an error when a server repeats a cursor, instead of looping forever.
- An id of `..` is refused. It used to be dropped from the URL, so the call reached another resource.
- `paginate` raises an error on any cursor it has seen, not only on the same one twice in a row.

### Changed

- Needs Node.js 22 or later (18 and 20 are past their end of life).
- `new LocksmithError(status, init)` no longer accepts bare problem fields. `VALUE_ROUTE_DENYLIST`, `PublicPaths` and
  the `...Wire` types are gone.
