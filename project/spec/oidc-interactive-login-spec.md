# Generic OIDC browser login

**Status:** Accepted; implemented — AUTH-019, AUTH-020, and AUTH-021 behavior-verified on the local deployment, and the real-IdP round trip proven by the `test:oidc` Keycloak suite, now part of `verify:iteration` (August 18, 2026)
**Date:** August 18, 2026
**Owner:** Artifact Server product engineering
**Companion documents:** [Product specification](./artifact-server-product-spec.md), [Conformance ledger](./conformance.yml), Workspaces self-host auth (`apps/rooms/src/auth/providers/oidc.ts` in the canonical Workspaces checkout)

## 1. What this adds and why

Self-hosted Artifact Server browser login today supports exactly one identity provider: WorkOS (`src/identity/workos-identity-provider.ts`, the only implementation of the `InteractiveIdentityProvider` port). A customer who runs their own OpenID Connect provider — Okta, Microsoft Entra, Google Workspace, Keycloak — cannot point Artifact Server at it directly.

The sibling Workspaces product already ships this: its self-host default is `AUTH_MODE=oidc` against any OpenID Connect provider, with WorkOS reserved for the hosted Cloudflare flavor (`SELF-HOST.md:83` refuses `AUTH_MODE=workos` in self-host). This spec brings Artifact Server to parity by adding a second, generic OIDC implementation of the existing provider port, deliberately mirroring Workspaces' configuration vocabulary, flow, and validation rules so the two products describe OIDC the same way.

Nothing else about identity changes in this original specification. The port stays as it is; sessions, CSRF, admission, members, API keys, and the deployment token are untouched. OIDC only answers "who is this person"; explicit member admission remains the default. [OIDC automatic browser admission](./oidc-auto-admission-spec.md) adds an optional issuer-scoped registration policy.

## 2. Goal and non-goals

| In scope | Out of scope, and why |
| --- | --- |
| Browser login (`/auth/login` → provider → `/auth/callback`) through any spec-compliant OIDC provider, on every deployment. | **MCP OAuth.** The MCP bearer path (`WorkOsMcpBearerVerifier`, `workos-oauth-metadata.ts`) assumes an OAuth authorization server that MCP clients can register against and that can introspect access tokens. A bare enterprise IdP is generally not that server. The WorkOS MCP verifier stays WorkOS-only; OIDC deployments use managed API keys for MCP, which already work everywhere. |
| Mirroring Workspaces' env-var vocabulary and validation. | **Replacing WorkOS.** The WorkOS plug remains the hosted flavor and keeps working unchanged. |
| A nonce on login attempts (small additive schema change, section 5). | **Directory sync, role mapping, SCIM, JIT provisioning beyond the existing bootstrap-administrator rule.** Admission stays explicit. |
| RP-initiated logout is **deferred** (open decision 3). | **Refresh tokens / offline_access.** Artifact Server sessions are server-side with their own lifetime; the id_token is used once at login. |

API keys, the deployment token, local browser login (`/auth/local`), and content sessions are unaffected.

The original provisioning exclusion above is extended only by the optional
[OIDC automatic browser-admission policy](./oidc-auto-admission-spec.md).
Directory sync, SCIM, and role/group mapping remain outside its scope.

## 3. Configuration

New variables, mirroring Workspaces' `OIDC_*` names under this repo's `ARTIFACT_SERVER_` prefix and secret conventions (`loadOptionalCredential` supports `<NAME>` xor `<NAME>_FILE`, `src/lifecycle/runtime-configuration.ts:554-595`):

| Variable | Required | Rule |
| --- | --- | --- |
| `ARTIFACT_SERVER_OIDC_ISSUER` | yes | `https://` origin-or-path URL, trailing slashes stripped, query/hash refused. Plain `http://` allowed only for `localhost`, `127.0.0.1`, `::1` (development), exactly Workspaces' `normalizeIssuer` rule. |
| `ARTIFACT_SERVER_OIDC_CLIENT_ID` | yes | Non-empty string. |
| `ARTIFACT_SERVER_OIDC_CLIENT_SECRET` / `…_FILE` | no | Optional: a public client using PKCE alone is valid, as in Workspaces. When set, sent as `client_secret` in the token-request form body (`client_secret_post`, what Workspaces does). |
| `ARTIFACT_SERVER_OIDC_SCOPES` | no | Default `"openid email profile"` (Workspaces' default). |
| `ARTIFACT_SERVER_OIDC_SUBJECT_CLAIM` | no | Default `sub`. The claim that binds a person on browser login and MCP; Microsoft Entra ID installations use `oid`, Okta installations `uid`. Mutable claims such as `email`, `upn`, and `preferred_username` fail startup. Added by [0029](decisions/0029-oidc-provider-claim-mapping.md). |
| `ARTIFACT_SERVER_OIDC_MCP_AUDIENCE` | no | Default `<origin>/mcp`. The one `aud` value MCP access tokens must carry; replaces the default. Requires an MCP scope in `ARTIFACT_SERVER_OIDC_MCP_SCOPES`, which every token must then grant. Added by 0029. |
| `ARTIFACT_SERVER_OIDC_MCP_SCOPES` | no | Space-separated scopes advertised as `scopes_supported` for `/mcp`. Added by 0029. |
| `ARTIFACT_SERVER_ORIGIN` | yes (shared) | Already required for WorkOS login; the redirect URI is exactly `<origin>/auth/callback`. |
| `ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL` | yes (shared) | Already required for WorkOS login; unchanged meaning. |

Rules, enforced at startup by an all-or-nothing loader mirroring `loadWorkOsConfiguration` (`src/cli/workos-configuration.ts:27-62`):

1. **Partial configuration fails startup** with a message naming every required variable, exactly like the WorkOS loader and the worker's `workOsAuthentication` guard (`deploy/cloudflare/src/worker.ts:190-204`).
2. **WorkOS and OIDC are mutually exclusive.** If any `ARTIFACT_SERVER_WORKOS_*` and any `ARTIFACT_SERVER_OIDC_*` variable are both set, startup fails: one installation has one browser-login provider. The check is presence-based over the raw environment (`assertOneBrowserLoginProvider`, run before either loader), so a leftover `ARTIFACT_SERVER_WORKOS_ISSUER` beside a complete OIDC family fails on the CLI exactly as it already did on the worker. This mirrors Workspaces' single `AUTH_MODE`, without introducing a mode variable — presence of a variable family selects the provider, absence of both means what it means today.
3. **No provider configured** keeps the provider-neutral application-layer behavior: `InteractiveLoginService` is constructed with `provider: null` and `/auth/login` answers `InteractiveLoginUnavailable` (`src/application/interactive-login.ts:105-106`). [The access-mode specification](./local-owner-and-private-team-access-spec.md) supersedes the old process-startup behavior for private-team entry points: they require one provider and do not enable `/auth/local` or the legacy installation bearer.
4. There is **no cookie-secret variable**. Workspaces needs `OIDC_COOKIE_SECRET` because its session is a stateless signed cookie; Artifact Server sessions are server-side records with digested tokens (`installation-access.ts` sessions), so no new secret exists to manage. Deliberate divergence, documented so nobody "ports" the variable.
5. `interactiveIdentityProvider` in runtime inspection widens from `"local" | "workos"` to `"local" | "workos" | "oidc"` (`src/lifecycle/runtime-configuration.ts:128`, `:478`).

## 4. The provider implementation

One new class, `OidcIdentityProvider` (`src/identity/oidc-identity-provider.ts`), implementing the existing port unchanged in role:

```
InteractiveIdentityProvider
  name: "oidc"                     // the login_attempts discriminator
  start(): { authorizationUrl, codeVerifier, state, nonce }
  complete(code, codeVerifier, nonce): ExternalIdentity
```

Flow, matching Workspaces' `providers/oidc.ts` decision for decision:

- **Discovery** is lazy at first login and cached per process: `GET <issuer>/.well-known/openid-configuration`, `issuer` echo must normalize to the configured issuer, `authorization_endpoint` / `token_endpoint` / `jwks_uri` required and validated as `https://` URLs with no credentials or fragment (local `http` only for local issuers). Discovery failure produces one operator-actionable log line naming the issuer and cause — the Workspaces `discoveryFailure` precedent — and surfaces to the browser as the existing generic `IdentityProviderFailure`.
- **Authorization redirect**: `response_type=code`, `client_id`, `redirect_uri=<origin>/auth/callback`, `scope`, `state` (256-bit random, digested into the attempt row exactly as today), `nonce` (128-bit random), `code_challenge` = S256(codeVerifier), `code_challenge_method=S256`. The service, not the provider, keeps owning attempt persistence: `start()` mints the values, `InteractiveLoginService.start` stores `{stateDigest, codeVerifier, nonce, provider: "oidc", returnTo, expiresAt}` (`interactive-login.ts:103-118`).
- **Token exchange**: form-encoded `grant_type=authorization_code`, `code`, `redirect_uri`, `client_id`, `code_verifier`, plus `client_secret` when configured. Response must contain an `id_token`.
- **id_token verification** with `jose` (already a dependency, `package.json:84`): signature against a cached `createRemoteJWKSet(discovery.jwks_uri)`, `issuer` = discovery issuer, `audience` = client id, `exp`/`nbf` with a fixed 30-second `clockTolerance` (divergence from Workspaces, which uses jose's zero default; self-hosted IdPs drift), and the `nonce` claim strictly equal to the attempt's stored nonce.
- **Claim mapping** to the existing `ExternalIdentity`:
  - `subject` = `sub` (required, non-empty).
  - `email` = `email` claim (required, non-empty; login fails without it — scope must include `email`).
  - `emailVerified` = the `email_verified` claim; **absent means `true`** (the operator configured this issuer as the trust anchor, and requiring the claim would break IdPs that omit it — Entra, some Keycloak realms — out of the box). An **explicit `email_verified: false`** maps to `false`, and the existing admission gate then refuses the login (`installation-access.ts:401-404`) — that is the IdP itself flagging the address, and honoring it costs nothing. This is the industry-standard posture (decided by the owner, August 18, 2026): trust the configured IdP, no extra configuration, refuse only what the IdP explicitly disavows. No `ASSUME_EMAIL_VERIFIED` variable exists.
  - `displayName` = `name`, else `given_name` + `family_name`, else the email — the same cascade as the WorkOS plug (`workos-identity-provider.ts:80-88`).
  - `provider` = **`"oidc:" + normalized issuer`** (e.g. `oidc:https://idp.example.com`). This is the durable half of the `(provider, subject)` member binding (`bindExternalIdentity`, `installation-access.ts`), and `sub` values are only unique per issuer, so the issuer belongs in the binding. Note the split: the *port's* `name` stays the constant `"oidc"` (it discriminates login-attempt rows), while the *identity's* `provider` is issuer-qualified (it discriminates people). If a deployment later changes issuer, existing `(provider, subject)` bindings stop matching by design; login then falls through to the active-member **email match**, which re-binds the member to the new issuer identity (`resolveExternalMember` always writes the binding after resolution, `installation-access.ts:442-448`) — so an issuer migration self-heals through verified email, and no data migration is needed.

**Nonce storage** is the one real port change: `InteractiveAuthorization` and `LoginAttempt` gain `nonce: string | null` (null for WorkOS, whose SDK handles its own flow), and `complete()` gains the nonce parameter, ignored by the WorkOS plug. `login_attempts` gains a nullable `nonce` column in all three identity repositories — additive migrations, SQLite schema 5→6, Postgres 4→5 (record + `expectedHistory`), D1 3→4 (upgrade statements). Rejected alternative: deriving the nonce from a hash of the stored `codeVerifier` avoids the column but is nonstandard cleverness; the column is boring and auditable.

## 5. Security requirements

- Redirect URI is exactly `<ARTIFACT_SERVER_ORIGIN>/auth/callback`; nothing caller-supplied ever reaches it. `returnTo` keeps the existing same-origin sanitizer, which validates the path **after** WHATWG normalization as well as before it: `/..//host` normalizes to the scheme-relative pathname `//host`, and a normalized path whose second character is `/` falls back to `/api/v1/session`.
- State is single-use and expiring (existing `consume` semantics, digest-matched); nonce is single-use by riding the attempt row; the code is single-use at the IdP and bound to the PKCE verifier.
- The callback is bound to the browser that started the login. `/auth/login` sets a short-lived `HttpOnly`, `SameSite=Lax` handshake cookie (`artifact_login`, `__Host-artifact_login` on HTTPS origins) carrying the raw `state`; `/auth/callback` refuses with `LoginAttemptRejected` unless the cookie matches the `state` query parameter under a constant-time comparison, before the attempt is consumed and before the provider is called. Without it, anyone could mint a state, authenticate as themselves, and drive a victim's top-level navigation to `/auth/callback` — planting the attacker's session in the victim's browser (RFC 6749 §10.12, OIDC Core §15.5.2). The cookie is cleared on completion.
- Discovery and token requests never follow redirects (`redirect: "manual"`; a 3xx is a provider failure) and carry a five-second budget, so no redirect can replay the client secret, authorization code, and PKCE verifier to an unvalidated host, and a stalled issuer cannot pin `/auth/callback` requests open.
- `login_attempts` rows created by the unauthenticated `/auth/login` are bounded: every insert first deletes the attempts that have passed `expires_at` in all three identity repositories.
- No id_token is accepted from any issuer other than the configured one; the JWKS is fetched only from the discovered `jwks_uri` under the issuer's validated origin rules; `alg` is whatever the JWKS key advertises via jose's verification (no `alg: none`, jose refuses it structurally).
- HTTPS-only endpoints except explicit local-development hosts (section 3 rule).
- Logged: provider name, issuer, and cause on discovery/exchange failure. Never logged: authorization codes, tokens, verifiers, client secret, id_token contents, email addresses at failure paths (match the existing generic `IdentityProviderFailure` message discipline).
- Admission remains last: by default, a verified OIDC identity that is not an admitted active member (or the bootstrap administrator on first contact, `installation-access.ts:417-440`) is refused with `IdentityAdmissionDenied`. The optional [automatic-admission policy](./oidc-auto-admission-spec.md) can admit an eligible new browser user as a normal member after the same validation.

<a id="refused-browser-sign-in"></a>
### Refused browser sign-in (AUTH-034)

An identity provider often holds a session for a different person than the one who wants Artifact Server, and silently reuses it. When admission refuses that identity, `/auth/callback` answers a top-level browser navigation (`Accept` names `text/html`, and any Fetch Metadata says `document`/`navigate`) with a self-contained 403 HTML page instead of the API error. The page names the email the provider returned to this browser, HTML-escaped because it is provider data, repeats the admission reason, and offers **Sign in with a different account**: a same-origin link to `/auth/login?prompt=select_account&returnTo=<sanitized original returnTo>`. That link starts an ordinary new attempt with fresh state, nonce, PKCE verifier, and handshake cookie. Every other client keeps the `IDENTITY_ADMISSION_DENIED` JSON body, which never carries the email.

`/auth/login` accepts `prompt=select_account` and refuses any other `prompt` value before redirecting. The generic OIDC provider forwards it as the OIDC Core `prompt=select_account`; the normal sign-in path sends no `prompt`. WorkOS AuthKit documents no `prompt` values, so the WorkOS provider expresses the same request with its documented `max_age=0`, which forces re-authentication. Admission stays fail-closed: the refusal creates no member, binding, or session, and only clears the spent handshake cookie.

<a id="issuer-group-roles"></a>
### Issuer group roles (AUTH-040 to AUTH-043)

Decision record: [0034](decisions/0034-oidc-group-roles-and-directory-sync.md).

`ARTIFACT_SERVER_OIDC_MEMBER_GROUPS` and `ARTIFACT_SERVER_OIDC_ADMINISTRATOR_GROUPS` are comma-separated lists of exact, case-sensitive group names; `ARTIFACT_SERVER_OIDC_GROUPS_CLAIM` names the claim (default `groups`). When either list names a group, the issuer's groups decide admission, role, and reactivation for generic OIDC identities, and the bootstrap-email rule admits no one. The browser reads the claim from the ID token; `/mcp` reads it from the access token, or from userinfo when that answers with the claim, and evaluates it on every call.

- **AUTH-040.** A verified identity whose groups include an administrator group is an administrator; otherwise one whose groups include a member group is a member. The member is admitted, restored (same member ID), promoted, or demoted to match. A reported groups claim with no configured group refuses admission with `IDENTITY_ADMISSION_DENIED` and deactivates an active member, which revokes their sessions and personal API keys. A claim that is present but not a list of strings is an `IDENTITY_PROVIDER_FAILURE`.
- **AUTH-041.** A sign-in or token that carries no groups claim reports no group information. An active member keeps their role and status and is signed in; anyone else is refused, and a deactivated member stays deactivated.
- **AUTH-042.** Group mapping, at sign-in and in directory sync, never demotes or deactivates the last active administrator, and never changes the local-owner administrator. Those members keep their role and status, and the last administrator can still sign in.
- **Admission.** Admitting or restoring someone through groups requires `email_verified` asserted exactly `true`, as automatic admission does. Group roles cannot be combined with `ARTIFACT_SERVER_OIDC_AUTO_ADMIT=true` or `ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS`; startup refuses the combination.
- **AUTH-043.** `GET /api/v1/members` reports `membershipSource`: `administrators` or `issuer-groups`. Under `issuer-groups`, admission, role changes, and reactivation answer `409 IDENTITY_CONFLICT`; renaming and deactivation work as before. Settings states that the identity provider's groups decide and hides the refused controls.

<a id="directory-sync"></a>
### Keycloak directory sync (AUTH-044)

`artifactserver maintenance sync-directory --once` reads every configured group from the Keycloak admin REST API (`<base>/admin/realms/<realm>`, derived from an issuer of the form `<base>/realms/<realm>`) with a client-credentials token obtained at the discovered token endpoint, then makes the installation's human members match: admit, restore, change role, and deactivate members no configured group lists, under the AUTH-042 rules. Settings: `ARTIFACT_SERVER_OIDC_DIRECTORY_PROVIDER=keycloak`, `ARTIFACT_SERVER_OIDC_DIRECTORY_CLIENT_ID`, and `ARTIFACT_SERVER_OIDC_DIRECTORY_CLIENT_SECRET[_FILE]`. Only enabled users with a verified email count.

The whole directory is read before the first write. The pass changes nothing and exits non-zero when a configured group is missing or reports no members, a token or admin request fails, times out, or redirects, pages repeat members, or no eligible user remains. Only an empty page ends a group's read. Requests never follow redirects, so the client secret and the admin token reach only the discovered token endpoint and the admin API. The pass prints one JSON summary line with `admitted`, `reactivated`, `roleChanged`, `deactivated`, `retained`, `unchanged`, and `skipped` counts.

## 6. Deployment surface

The provider uses only `fetch` and `jose` — both Workers-safe — unlike the WorkOS plug's `@workos-inc/node`. Private-team single-server, Kubernetes, Compose, external-storage, and Cloudflare deployments can use it. Direct local-owner mode deliberately refuses an external browser provider.

| Deployment | Change |
| --- | --- |
| Private-team CLI / single server / compose / Helm | `loadOidcConfiguration` sits beside `loadWorkOsConfiguration`; private-team entry points require WorkOS xor OIDC (neither or both → startup error). Direct `artifactserver start` stays local-owner mode and refuses either provider. Compose and Helm document and validate the same provider variables. |
| Cloudflare worker | `WorkerEnvironment` gains the `ARTIFACT_SERVER_OIDC_*` bindings; the existing `workOsAuthentication` guard becomes a provider selection with the same all-or-nothing and mutual-exclusion rules. Hosted Plannotator deployments keep configuring WorkOS. |
| Hosted recommendation, not refusal | Workspaces hard-refuses `AUTH_MODE=workos` in self-host because WorkOS there is coupled to hosted billing and multi-org membership. Artifact Server has no such coupling — one installation, one membership list — so this spec **documents** WorkOS as the hosted flavor and OIDC as the self-host flavor but refuses neither combination. The only refusal is configuring both at once. |

Docs to update: `.env.example`, `packaging/compose/README.md`, Helm chart values and README, `project/spec/cloud-deployment-contract.md` (login variables table), product spec sharing/login prose.

## 7. Conformance

Module `authorization`, three new requirements in the existing ledger style (source: this file; statuses start `specified`, empty evidence):

| ID | Kind | Behavior (short) | -B acceptance | -F acceptance |
| --- | --- | --- | --- | --- |
| AUTH-019 | behavior | A deployment configured with a generic OIDC issuer completes browser login through discovery, auth-code with PKCE and nonce, id_token verification, and normal admission, on every deployment kind. | Sign in against a real stub OIDC provider; an admitted member gets a session, the bootstrap administrator is admitted on first contact, display name and issuer-qualified binding are recorded, and a second login reuses the binding. | With automatic admission disabled, an unadmitted verified identity, an unverified email, and a missing email are refused without creating members or sessions. |
| AUTH-020 | security | The OIDC callback fails closed on every token-validation defect. | Valid logins succeed under a 30-second clock skew. | Wrong signature, wrong issuer, wrong audience, expired token, replayed or unknown state, expired attempt, and wrong nonce are each refused; no session or member is created; codes and tokens never appear in logs. |
| AUTH-021 | constraint | OIDC configuration is all-or-nothing, mutually exclusive with WorkOS, and issuer/endpoint URLs obey the HTTPS rules. | A complete OIDC configuration boots and reports `interactiveIdentityProvider: "oidc"`; absence of both providers keeps login unavailable while keys still work. | Partial OIDC configuration, WorkOS-plus-OIDC together, a non-HTTPS non-local issuer, and discovery documents with a mismatched issuer or credentialed/fragmented endpoint URLs each fail startup or login without weakening the running server. |
| AUTH-029 | constraint | A configured subject claim, MCP audience, and MCP scopes, and issuers that omit the PKCE methods ([0029](decisions/0029-oidc-provider-claim-mapping.md)). | An Entra-shaped issuer binds one member by `oid` across browser login and an email-less MCP token. | Missing subject claim, the default audience beside a configured one, ID tokens sharing the audience, tokens granting no MCP scope, PKCE lists without S256, mutable subject claims, and malformed configuration are refused. |
| AUTH-034 | behavior | A refused browser sign-in names the provider account and offers a different-account sign-in; API clients keep JSON. | Refused OIDC sign-in renders the page, its link reaches the provider with `prompt=select_account` and fresh state, and an admitted account then signs in. | Hostile emails and return paths are escaped, JSON and non-navigation clients keep the exact error without the email, other `prompt` values are refused, and nothing is created for the refused person. |
| AUTH-040 | security | Issuer groups admit people and set their role at every sign-in. | Groups admit, promote, demote, and restore the same member. | Outside the groups: refused, deactivated, signed out; a malformed claim fails. |
| AUTH-041 | security | A missing groups claim is no information. | An active member keeps role and status. | No one new is admitted and no one is restored. |
| AUTH-042 | security | Groups never remove the last active administrator or the local owner. | Sign-in keeps the last administrator. | Directory sync keeps the last administrator and the local owner. |
| AUTH-043 | behavior | Groups are authoritative for admission, role, and reactivation. | The members API reports `issuer-groups`; rename and deactivation work. | Manual admission, role change, and reactivation answer 409. |
| AUTH-044 | security | Keycloak directory sync applies the groups before first sign-in and never acts on a partial read. | Paged groups are admitted with roles, re-roled, deactivated, and restored. | Missing, empty, failed, capped, repeating, or redirected reads change nothing. |

**Test plan** (repo rules: no module mocks, real boundaries): a stub OIDC provider in `tests/support/stub-oidc-provider.ts` — a real in-process HTTP server that serves `/.well-known/openid-configuration`, a JWKS for a freshly generated ES256 key, an authorize endpoint that redirects with `code` and echoes `state`, and a token endpoint that signs real id_tokens with configurable claims (`nonce`, `aud`, `iss`, `exp`, `email_verified`). Workspaces' module-level `setOidcFetchForTesting` seam is exactly what this repo's no-module-mocking rule forbids; the stub server replaces it. Conformance tests drive the real HTTP app: `GET /auth/login` → follow the redirect to the stub → callback → assert session cookie, member records, and the failure matrix. Local `http://127.0.0.1` issuers are legitimate under the section-3 rule, so the stub needs no TLS.

## 8. Touch list

New: `src/identity/oidc-identity-provider.ts`, `src/cli/oidc-configuration.ts`, `tests/support/stub-oidc-provider.ts`, `tests/conformance/auth-019-oidc-login.test.ts`, `auth-020-oidc-validation.test.ts`, `auth-021-oidc-configuration.test.ts`, `project/spec/decisions/0020-generic-oidc-login.md`.

Edited: `src/application/interactive-login.ts` (nonce on `InteractiveAuthorization`, `complete` signature), `src/core/installation-identity.ts` (`LoginAttempt.nonce`), `src/identity/workos-identity-provider.ts` (accept-and-ignore nonce), `src/storage/sqlite-identity-repository.ts` + `sqlite-schema.ts` (5→6), `src/storage/postgres-identity-repository.ts` + `postgres-migrations.ts` (4→5 + `expectedHistory`), `deploy/cloudflare/src/d1-identity-repository.ts` + `d1-migrations.ts` (3→4) , `src/lifecycle/runtime-configuration.ts` (provider union), `src/cli/main.ts`, `src/cli/lifecycle-commands.ts`, `deploy/cloudflare/src/worker.ts`, `.env.example`, `packaging/compose/README.md`, Helm values, `project/spec/cloud-deployment-contract.md`, `project/spec/conformance.yml`, product spec login prose.

## 9. Confidence notes: verified against source vs. assumed

Verified (file:line, both repos):

- Workspaces generic OIDC: env names and rules (`OIDC_ISSUER/CLIENT_ID/CLIENT_SECRET(optional)/SCOPES/COOKIE_SECRET≥32B/SESSION_MAX_AGE 300..604800`, `apps/rooms/src/auth/providers/oidc.ts:236-267`, `:436-447`); HTTPS-only issuer with localhost-http escape (`:405-433`); discovery validation incl. issuer echo and credential/fragment refusal (`:288-321`, `:466-489`); PKCE S256 + 128-bit nonce + sealed state cookie (`:224-233`, `provider.ts:315-326`); `client_secret_post` (`:337-344`); id_token required, JWKS-verified with `issuer`+`audience`, nonce strict-equal, `sub`+`email` required (`:117-133`); identity `oidc:<issuer>:<sub>` (`:191`); no `email_verified` check anywhere in that file; `AUTH_MODE` set `workos|cloudflare_access|oidc|dev-session`, default `workos`, dev-session production refusal (`config.ts:13-62`); self-host default `oidc` and `AUTH_MODE=workos` refused (`SELF-HOST.md:81-94`).
- Artifact Server seam: port shape and service-owned PKCE state (`src/application/interactive-login.ts:24-38`, `:103-118`); `provider: null` ⇒ login unavailable (`:105`); `returnTo` sanitizer (`:141-160`); admission refuses unverified email and unadmitted people, binds `(provider, subject)`, falls back to email match, bootstrap-admits the first administrator (`src/application/installation-access.ts:391-440`); WorkOS plug shape and display-name cascade (`src/identity/workos-identity-provider.ts`); all-or-nothing WorkOS loader with `_FILE` secret convention (`src/cli/workos-configuration.ts:27-62`, `src/lifecycle/runtime-configuration.ts:554-595`); worker guard (`deploy/cloudflare/src/worker.ts:190-204`); `login_attempts` columns today have no nonce (`src/storage/sqlite-identity-repository.ts:545-556`); `jose@6.2.9` already in dependencies (`package.json:84`); `interactiveIdentityProvider: "local" | "workos"` (`src/lifecycle/runtime-configuration.ts:128`, `:478`); AUTH ids currently end at AUTH-018 (`project/spec/conformance.yml:1323`); CMT entries establish the precedent of citing a `.md` spec as ledger source.
- Workers compatibility: the generic provider needs only `fetch` + `jose`; the WorkOS plug's `@workos-inc/node` is not involved. The worker already constructs hosted authentication via the same seam (`worker.ts:205-217`).

Resolved during implementation:

- The provider imports only jose/effect/zod (zero `node:` imports) and compiles under the worker tsconfig; worker tests cover configuration selection. Cold-start JWKS refetch is accepted behavior.
- Helm plumbing needed real template work (`packaging/helm/artifact-server/templates/_helpers.tpl` validation guards, secret item, runtime env block), delivered with the values. `scripts/verify-helm-chart.sh` does not yet assert the three OIDC render-failure guards — cheap follow-up.

## 10. Decisions recorded (owner, August 18, 2026)

1. **`email_verified`:** absent means verified; only an explicit `email_verified: false` refuses the login. No escape-hatch variable. Rationale: this is an open-source self-host path — it must work out of the box with every mainstream IdP, with no extra configuration and no invented guardrails. Section 4 carries the behavior.
2. **No mode refusals:** nothing blocks a self-hoster from using WorkOS or a hosted deployment from using generic OIDC. The docs state the typical pairing (WorkOS for Plannotator-hosted, OIDC for self-host); the software refuses neither. Anyone who wants WorkOS can keep using it.
3. **Logout stays local:** signing out revokes the Artifact Server session only — the normal behavior for SSO-connected applications. RP-initiated IdP logout (`end_session_endpoint`) is a small later addition if a customer's security team asks for it; discovery already fetches the document that advertises it.
