# 0032: Members rotate their own API keys from a browser session

**Status:** Accepted
**Date:** December 13, 2026

Amends "only human administrators can ... manage API keys" in the
[local-owner and private-team access spec](../local-owner-and-private-team-access-spec.md)
and the API keys section of the
[single-application administration spec](../single-application-administration-spec.md#api-keys).
Recorded as AUTH-035.

## Decision

A member who is not an administrator can list the managed API keys issued to
them and rotate one of their own active keys. Rotation works exactly as an
administrator's rotation does. Administrators keep every existing power.
Members still cannot issue or revoke keys, and never see or rotate service
keys or another member's keys.

| Caller | List keys | Rotate a key |
| --- | --- | --- |
| Administrator, any credential the administrator check accepts today | every key | any active key |
| Member, interactive browser session | their own keys | their own active key; any other key answers 404 |
| Member's own API key, or a direct-human OAuth or OIDC bearer | 403 | 403 |
| Service key or installation token | 403 | 403 |

## Why

Rotating a key used to need an administrator, so a member who suspected a
leak had to find one. The owner of a key is the person best placed to replace
it quickly.

## Recorded decisions

### Only an interactive session can self-rotate

If a key could rotate itself, a leaked key would let an attacker revoke the
owner's copy and receive a fresh secret. So self-service needs the member's
browser session, which also carries the CSRF check.

The principal model had no record of how a person was authenticated: a browser
session and an OAuth or OIDC bearer both produce a direct human principal. A
new optional `credential` field on `Principal` is set to `application-session`
only by installation access when it verifies a browser session. Every other
credential leaves it absent, so an unknown or new credential fails closed. The
check lives in the installation-access service, not in HTTP, so every
deployment that shares the service (Node with SQLite, external storage with
Postgres, and the Cloudflare Worker with D1) enforces it.

### Listing needs a session too

Only the browser page lists a member's keys. Refusing the list to API keys
costs nothing and keeps a leaked key from learning the names, prefixes, and
capabilities of its owner's other keys.

### Other keys look like missing keys

A member's list never shows another principal's key, so rotating one answers
`404` with the same message as an unknown key.

### Stale sessions

The service re-reads the member before it lists or rotates. A member
deactivated on another replica is refused even while this process still holds
their cached session. Storage keeps its own guard: deactivation revokes the
member's keys in one transaction, and rotation revokes the previous key only if
it is still unrevoked, so a race between the two cannot leave a working
replacement.

No repository or migration changes: the service filters the existing key list
by owner.
