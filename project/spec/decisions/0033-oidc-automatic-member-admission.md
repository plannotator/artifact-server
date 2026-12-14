# 0033: Opt-in automatic member admission after OIDC browser login

**Status:** Accepted
**Date:** December 13, 2026

Amends "explicit member admission still decides whether they may enter" and
"Admission stays explicit" in [0020](./0020-generic-oidc-login.md). Requested in
issue #89 by teams that run Dex, Microsoft Entra ID, and Google Workspace.
Specified in [OIDC automatic browser admission](../oidc-auto-admission-spec.md)
and recorded as AUTH-037.

## Decision

An installation that signs people in with a generic OIDC issuer can opt in to
admitting them automatically on their first browser login. Explicit admission
stays the default. `ARTIFACT_SERVER_OIDC_AUTO_ADMIT` accepts exactly `true` or
`false` and defaults to `false`. The optional
`ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS` limits new members to a list of
exact email domains. Helm exposes the same settings as `identity.oidcAutoAdmit`
and `identity.oidcAllowedEmailDomains`.

When the setting is on, an unknown person who completes a valid OIDC browser
login against the configured issuer is admitted only if every condition holds:

1. The installation already has members, so the bootstrap administrator has
   signed in.
2. The ID token carries `email_verified` as the JSON boolean `true`.
3. The domain list is empty, or it contains the whole domain after the last `@`
   of the normalized email. The comparison is case-insensitive and exact.
4. No member with that issuer and subject, and no member with that email,
   exists in any status.

The new member always gets the member role. If any condition fails, the person
gets the same `IDENTITY_ADMISSION_DENIED` refusal, and the same refused sign-in
page, as an unadmitted person today. No member, binding, or session is created.

## Why

Issue #89 asks for it. A team whose issuer already decides who may sign in had
to keep a second list in Artifact Server and admit every person by hand. When
the operator turns the setting on, the operator delegates first admission to
the issuer. The rules below keep that delegation narrow.

## Recorded decisions

### Only a positive `email_verified` assertion admits

Decision 0020 treats an absent `email_verified` claim as verified, because the
operator already trusts the configured issuer and some issuers never send the
claim. That rule still decides whether a person an administrator admitted can
sign in. It does not decide automatic admission. Here the email is the only
fact that ties a stranger to the installation and to the domain list, so the
issuer must assert it.

Only the boolean `true` counts. The ID-token claim schema already refuses a
non-boolean `email_verified` as a malformed token, so a string `"true"` fails
the login before admission. No supported issuer needs the string form: Google,
Okta, Keycloak, and Dex send a boolean. Microsoft Entra ID does not send the
claim by default, so an Entra installation admits nobody automatically and
keeps explicit admission. A wrong guess here gives access to a stranger. A
refusal only means that an administrator admits the person by hand.

The provider port carries the assertion as `emailVerifiedAsserted`, separate
from the existing `emailVerified` ("not refuted") flag. Every provider sets it
explicitly: the OIDC browser and MCP paths set it only for a boolean `true`,
and WorkOS sets it from its own verified flag.

### Never administrator, never reactivation

Automatic admission always grants the member role. Only the existing bootstrap
rule creates the first administrator, and only an administrator promotes
anyone. With the setting on, the subject and email lookups include inactive
members, so a deactivated person stays refused even when the issuer sends a
changed email for the same subject, or the same email with a new subject. The
admission insert never updates an existing row, so it cannot reactivate a
member. Only an administrator reactivates a member.

### Exact domains only

A domain entry is a hostname without wildcards, ports, or a trailing dot.
Startup fails on a malformed entry, also when the setting is off. The match is
equality with the text after the last `@`. Suffix and prefix tricks such as
`evil-example.com`, `sub.example.com`, and `example.com.attacker.test` do not
match `example.com`. Subdomains must be listed one by one.

### Browser login on the configured issuer only

The policy is bound to `oidc:<normalized issuer>` and applies only to the OIDC
browser callback. MCP bearer tokens, WorkOS, and local-owner login keep explicit
admission. An MCP access token is often presented by an arbitrary registered
client and can carry mutable profile claims (decision 0028), so it must never
create a member. A person admitted through the browser can then connect an MCP
client as that member.

### Concurrent first logins converge

Two simultaneous first logins for the same email race on the unique member
email. The loser reads the winner's member, refuses it if it is inactive, and
binds to it. Both sessions name one member. Replicated Postgres runtimes are
covered by the same rule.

### No schema change

The rule needs two lookups that include inactive members. They are new queries
on the existing tables in SQLite, Postgres, and Cloudflare D1, so no repository
needs a migration.

## What stays excluded

- Group or role mapping from issuer claims. This is a separate proposal.
- Directory sync, SCIM, and deprovisioning when the issuer removes a person.
  Deactivation stays an administrator action.
- Automatic admission through WorkOS or MCP bearer tokens.

## Rejected alternatives

### Trust an absent `email_verified` claim, as browser login does

This would let Entra installations use the setting without more configuration.
It would also admit a stranger based on an address that the issuer never
verified, for example an email field that a user can edit. The maintainers
chose to refuse admission when the issuer does not assert the claim.

### Accept the string `"true"`

No supported issuer needs it. Accepting it would also widen a claim schema that
explicit admission shares, which is a separate change.

### Suffix domain matching

Suffix matching is a common source of bypasses (`evil-example.com`). An exact
list is longer to write, but an operator can read it without guessing.
