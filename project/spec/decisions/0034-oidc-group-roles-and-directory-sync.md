# 0034: Issuer groups decide membership when group roles are configured

**Status:** Accepted
**Date:** December 13, 2026

Amends manual admission in [0020: Generic OIDC login](0020-generic-oidc-login.md)
and role changes (AUTH-032) for installations that configure issuer group
roles. Specified in the
[OIDC interactive login spec](../oidc-interactive-login-spec.md#issuer-group-roles).
Recorded as AUTH-040 through AUTH-044. Takes precedence over automatic
admission ([0033](0033-oidc-automatic-member-admission.md)) by refusing to combine with it.

## Decision

A generic OIDC installation may set `ARTIFACT_SERVER_OIDC_MEMBER_GROUPS`,
`ARTIFACT_SERVER_OIDC_ADMINISTRATOR_GROUPS`, or both. When either names a
group, the identity provider's groups decide who is a member, each member's
role, and who returns after deactivation. Administrators no longer decide
those three things in Settings. With neither set, nothing changes.

Each browser sign-in and each OIDC MCP access token is evaluated:

| What the sign-in reports | Active member | Deactivated member or unknown person |
| --- | --- | --- |
| An administrator group | Becomes or stays administrator | Restored or admitted as administrator |
| A member group, no administrator group | Becomes or stays member | Restored or admitted as member |
| A groups claim with no configured group | Deactivated and refused | Refused |
| No groups claim at all | Unchanged, and signed in | Refused |

Admitting or restoring someone through groups needs the provider to assert
`email_verified` exactly `true`, the same rule automatic admission uses
(0033). An absent or `false` claim admits no one; an active member keeps
signing in as before.

### Group roles and automatic admission

Group roles and automatic admission (0033) answer the same question, who may
join, in two different ways. An installation chooses one. With either group
list set, `ARTIFACT_SERVER_OIDC_AUTO_ADMIT=true` or a non-empty
`ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS` stops startup (and `config
check`) with an error, and the Helm chart refuses to render the same values.
`ARTIFACT_SERVER_OIDC_AUTO_ADMIT=false` is accepted. Inside the application,
an installation with group roles never consults an automatic-admission
policy, so the groups win even if a caller wires both.

A startup error was chosen over a warning: a warning that one admission
setting is ignored is easy to miss in logs, and the operator who set
`AUTO_ADMIT=true` expected people outside the groups to get in.

Two rules from member administration always win over the groups:

- The last active administrator is never demoted or deactivated by groups.
  They keep their role and can still sign in. Once another person's groups
  make them an administrator, the next sign-in applies the first person's
  groups.
- In local-owner mode, the stable local administrator is never changed.

While groups decide, the members API reports
`membershipSource: "issuer-groups"`, and Settings says so. The server refuses
manual admission, role changes, and reactivation with `409 IDENTITY_CONFLICT`,
and Settings hides those controls. Renaming a member and deactivating a member
stay available. Deactivation ends the person's sessions and personal API keys
at once. If their groups still admit them, their next sign-in restores them;
to keep them out, remove them from the groups.

### Keycloak directory sync

`artifactserver maintenance sync-directory --once` reads the configured groups
from the Keycloak admin REST API and applies the same rules to people who have
not signed in yet, and to leavers who never come back. It authenticates with a
client-credentials service account that needs only the `realm-management`
roles `view-users` and `query-groups`.

One pass reads every configured group completely before it writes anything. It
changes nothing, and exits non-zero, when:

- a configured group does not exist, or the directory leaves one out;
- a configured group reports no members;
- the token or any admin request fails, times out, or redirects;
- a page repeats members already read, so the pages are not advancing;
- no enabled user with a verified email remains in the configured groups.

Only an empty page ends a group's read, so a server or proxy that serves
shorter pages than requested cannot end the read early. The pass never demotes
or deactivates the last active administrator or the local-owner administrator;
it reports them as `retained`. The Helm chart gives the directory secret and
settings only to the sync CronJob.

## Why

**A missing claim is no information.** OIDC MCP access tokens often carry no
groups claim unless the operator adds a mapper to that token. Reading a
missing claim as an empty list deactivated every member on their next MCP
call. A sign-in that reports no groups therefore leaves an active member as
they are, and admits no one new, because there is nothing to admit them by.

**Groups are authoritative, not advisory.** A manual role change in Settings
would last only until the person's next sign-in, when their groups would set
it back. Two sources of truth that silently overwrite each other are worse
than one, so while group roles are configured the server refuses the manual
decisions the groups own, and the UI says where to make the change.

**Deactivation stays manual.** Group changes reach a browser session only at
the person's next sign-in or MCP call, or the next directory sync. An
administrator who must stop someone now can deactivate them, which revokes
sessions and keys at once. The person cannot return unless the identity
provider still admits them.

**The last-administrator rule is product-wide.** An installation with no
active administrator cannot be administered. Group mapping uses the same
guarded storage operations as Settings, so the rule holds under concurrent
sign-ins and sync passes on several replicas.

**An empty or partial directory is far more likely a failure than a mass
departure.** The sync refuses to act on one rather than deactivate everyone in
a group. A group that is really empty must be removed from the configuration.

## Alternatives rejected

- **Store manual role overrides beside group roles.** Needs a schema change
  and makes it unclear which source wins.
- **Treat a missing claim as an empty list.** Deactivates members whose access
  tokens lack the mapper.
- **Demote, then deactivate, the last administrator.** Leaves the
  installation without an administrator.
- **End a group's read at a short page.** A capping server or proxy would turn
  a partial read into mass deactivation.

## Known limits

- Under group roles, `/mcp` re-reads the person's groups on every call instead
  of reusing the stored subject binding. A token without an email claim also
  costs one userinfo request per call. A call whose groups match the stored
  role and status writes nothing: the role, status, and subject binding are
  written only when they change.
- The sync reads top-level Keycloak groups by exact name. Subgroups and full
  group paths are not supported; configure the mapper with the full path off.
- Keycloak is the only directory provider.
- A sync pass runs against storage directly. A server process may keep a
  cached session for up to the authentication cache TTL after a pass
  deactivates its member.
- Group roles and directory sync are wired for the Node runtimes (Compose and
  Helm). The Cloudflare Worker and the AWS and GCP stacks do not read these
  settings.
