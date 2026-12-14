# Deploy Artifact Server

Artifact Server supports local, single-server, Kubernetes, and managed-cloud deployments.

## Choose a deployment

| Deployment | Data layer | Detailed guide |
| --- | --- | --- |
| Cloudflare | D1 and R2 | [Cloudflare](../deploy/cloudflare/README.md) |
| Compact Compose | SQLite and one file volume | [Compose](../packaging/compose/README.md) |
| External-storage Compose | PostgreSQL and S3-compatible storage | [Compose](../packaging/compose/README.md) |
| Kubernetes | PostgreSQL and object storage | [Helm](../packaging/helm/artifact-server/README.md) |
| AWS | ECS, RDS, and S3 | [AWS Pulumi](../deploy/pulumi/aws/README.md) |
| Google Cloud | Cloud Run, Cloud SQL, and Cloud Storage | [Google Cloud Pulumi](../deploy/pulumi/gcp/README.md) |

## Configure the shared boundaries

Each remote deployment needs these boundaries:

1. Configure one HTTPS application origin.
2. Configure a separate wildcard content domain.
3. Configure WorkOS or one generic OIDC provider.
4. Admit team members through Artifact Server, or enable OIDC automatic admission.
5. Store service credentials outside source control.
6. Back up the database and artifact files.
7. Pin release deployments to an immutable image digest.

The application origin serves Artifact Server, its API, and its MCP endpoint. The content domain serves untrusted artifact files.

## Select storage

Compact Compose uses one SQLite database and one file volume. Run only one application process with this data layer.

External-storage deployments use PostgreSQL and object storage. These deployments support replaceable application processes and horizontal scaling.

### Authenticate to Amazon RDS with IAM

By default the application reads a database password from `ARTIFACT_SERVER_DATABASE_URL` or `ARTIFACT_SERVER_DATABASE_URL_FILE`. On Amazon RDS for PostgreSQL or Aurora PostgreSQL it can instead sign an IAM authentication token for each new connection, so no long-lived database password exists.

| Variable | Value |
| --- | --- |
| `ARTIFACT_SERVER_DATABASE_AUTH` | `rds-iam`. The default is `password`. |
| `ARTIFACT_SERVER_DATABASE_URL` or `_FILE` | A URL with no password that names the database user, the RDS endpoint, and the database, for example `postgresql://artifactserver@mydb.abc123.us-east-1.rds.amazonaws.com:5432/artifactserver?sslmode=verify-full`. |

An Amazon RDS endpoint (an instance, an Aurora cluster or reader, or an RDS Proxy) puts its region before `rds.amazonaws.com`, so the server reads the region from the URL. A custom DNS name, such as a CNAME, cannot be parsed, so the process must have `AWS_REGION` (or, failing that, `AWS_DEFAULT_REGION`) set to the region of the RDS instance. For an RDS endpoint the host decides and these variables are ignored.

The server fails at configuration time, before it opens a connection, when the region cannot be determined, or when the URL has a password, has no user, does not set `sslmode` to `require`, `verify-ca`, or `verify-full`, or sets a `host`, `port`, `user`, or `password` query parameter. IAM tokens are never sent without TLS, and a query parameter cannot make the server sign a token for a different host or user than it connects to. Use `verify-full` and trust the RDS certificate authority: the release image ships the Amazon RDS global CA bundle at `/usr/local/share/ca-certificates/aws-rds-global-bundle.pem` for `NODE_EXTRA_CA_CERTS`.

Prepare the database and the identity before you switch:

1. Turn on IAM database authentication for the RDS instance.
2. Create the database user and grant it the `rds_iam` role: `CREATE USER artifactserver WITH LOGIN; GRANT rds_iam TO artifactserver;`. A user with `rds_iam` can no longer sign in with a password. Grant the user the same privileges on the database that the password user had.
3. Give the process an AWS identity (EKS Pod Identity, IRSA, an ECS task role, or an instance profile) whose policy allows `rds-db:connect` on `arn:aws:rds-db:<region>:<account>:dbuser:<db-resource-id>/<database-user>`. The server finds credentials through the AWS default provider chain, as it does for S3.

An RDS IAM token is valid for 15 minutes and is checked only when a connection opens. The server signs a token before it opens its first connection, so a process with no usable AWS credentials fails at startup. It then signs a new token every five minutes. If a refresh fails, the server keeps the previous token, which keeps working until it expires, and logs a warning that never contains the token. Existing connections are not affected by token expiry. Signing is local and calls no network service.

`migrate`, `integrity check`, `config check`, and the serving processes all use the same settings. In the Helm chart, set `configuration.postgresAuth: rds-iam`; see the chart README.

## Configure authentication

Local-owner access works only on an exact loopback origin. Do not use it for remote access.

Remote deployments use WorkOS or a generic OIDC provider. Network access and application authorization remain separate controls.

### Admit members through OIDC browser login

By default, an administrator admits each person, and a successful
identity-provider login without an active membership is refused. For an issuer
that already controls who may sign in, such as Dex with a corporate connector or
a Google Workspace domain, set `ARTIFACT_SERVER_OIDC_AUTO_ADMIT=true`. A person
the issuer signs in is then admitted on their first browser login. The switch
accepts exactly `true` or `false` and defaults to `false`.

Automatic admission follows these rules:

1. The ID token must carry `email_verified` as the JSON boolean `true`. An absent
   claim or `false` gets the same refusal page as any unadmitted person. A string
   such as `"true"` is a malformed token and fails the login.
2. A new person always gets the member role. Automatic admission never grants
   administrator. An administrator can change the role later.
3. A deactivated member stays refused. Automatic admission never reactivates a
   member, also when the issuer sends a changed email for the same subject.
4. Existing members keep their role and sign in as before.
5. The first sign-in on an empty installation is still the bootstrap
   administrator (`ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL`). Nobody is admitted
   automatically before that person signs in.
6. Only the configured OIDC browser login admits. WorkOS, local-owner login, and
   MCP bearer tokens keep explicit admission. A person admitted through the
   browser can then connect an MCP client.

Google Workspace, Okta, Keycloak, and Dex send `email_verified`. Microsoft Entra
ID does not send it by default, so on Entra nobody is admitted automatically;
admit people explicitly.

`ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS` optionally limits new members to a
comma-separated list such as `example.com,example.org`. Leave it unset or empty
to admit every person the issuer signs in. Each entry is an exact domain without
wildcards. The server compares it, case-insensitively, with the whole domain after
the last `@` in the email: `example.com` does not match `sub.example.com`,
`evil-example.com`, or `example.com.attacker.test`. The list applies only to new
automatic admissions. A member an administrator admitted can sign in from any
domain.

Both variables belong to the OIDC configuration family. They require a complete
OIDC configuration, also when automatic admission is off. An invalid switch value
or a malformed domain list fails startup. For Helm, use `identity.oidcAutoAdmit`
and `identity.oidcAllowedEmailDomains`.

### Use a generic OIDC issuer for MCP

The issuer configured for browser login also protects `/mcp`. Agents present an
end-user access token, and the server records the person who obtained it. The
server never issues client credentials and never runs an authorization server of
its own.

The issuer must provide four things:

- an OpenID Connect discovery document at `<issuer>/.well-known/openid-configuration`;
- access tokens signed as JWTs with RS256 or ES256, verifiable against the
  published JWKS;
- the authorization code flow with S256 PKCE;
- an access token whose `aud` contains the exact `<ARTIFACT_SERVER_ORIGIN>/mcp`.

The audience is the one step an operator must configure. Providers do not bind a
resource URL on their own. In Keycloak, add a client scope with an audience
mapper whose included custom audience is that exact URL, and assign the scope to
the client the agents use. Okta sets the audience on a custom authorization
server. A provider that supports RFC 8707 resource indicators can bind it per
request instead.

A provider that cannot bind the URL can name a different audience instead. Set
`ARTIFACT_SERVER_OIDC_MCP_AUDIENCE` to the exact value its access tokens carry;
it then replaces `<ARTIFACT_SERVER_ORIGIN>/mcp`. Set
`ARTIFACT_SERVER_OIDC_MCP_SCOPES` to the scopes a client must request for such
a token, and the server advertises them in its protected-resource metadata.

When the audience is the client ID, an ID token issued to the same client
carries the same `aud`. The audience override therefore requires at least one
MCP API scope in `ARTIFACT_SERVER_OIDC_MCP_SCOPES`; `openid`, `profile`,
`email`, `address`, `phone`, and `offline_access` do not count. The server
refuses to start without one, and refuses every token whose `scope` or `scp`
claim grants none of them. A token may name a URI-form scope by its last path
segment, as Entra does: `<ARTIFACT_SERVER_ORIGIN>/mcp/access` is granted as
`access`.

`ARTIFACT_SERVER_OIDC_SUBJECT_CLAIM` changes the claim that binds a person on
browser login and on `/mcp` from `sub`. It must name a stable identifier that
the issuer never reassigns, such as `oid` or `uid`. The server refuses to start
with a claim that people can change or that can pass to someone else: `email`,
`upn`, `preferred_username`, `unique_name`, `name`, `given_name`,
`family_name`, `middle_name`, `nickname`, `login`, `username`, or
`phone_number`.

On first use, the token or the issuer's userinfo response must carry the
person's `email` with `email_verified: true`. A person who already signed in
through the browser is recognized by issuer and subject and needs neither.

Register the client the agents use in one of two supported ways:

- the issuer offers RFC 7591 dynamic client registration, its discovery document
  advertises `registration_endpoint`, and each client registers itself;
- an administrator registers one client in the issuer and gives its client ID to
  the agents that need it.

Artifact Server publishes RFC 9728 protected-resource metadata at
`/.well-known/oauth-protected-resource/mcp` naming the issuer, and answers an
unauthenticated MCP request with `401` and a `resource_metadata` challenge, so a
compliant client finds the issuer without further configuration.

Clients that cannot complete OAuth keep using administration-issued API keys.
Tokens that name another resource are refused. ID tokens and other JWTs that are
not access tokens are refused too: a JOSE `typ` other than `at+jwt` or `JWT`,
or an ID-token claim such as `nonce` or `at_hash`.

The server reads the issuer's discovery document once at startup. If the issuer
cannot be reached then, the server logs a warning and starts with browser login
and API keys only. MCP OAuth stays off until the next restart.

### Use Microsoft Entra ID

Entra ID works for browser login and for `/mcp` with one app registration that
represents Artifact Server:

1. Register a single-tenant web application. Add the redirect URI
   `<ARTIFACT_SERVER_ORIGIN>/auth/callback`, create a client secret, and in the
   manifest set `api.requestedAccessTokenVersion` to `2`
   (`accessTokenAcceptedVersion` in the older manifest format).
2. Under **Expose an API**, set the Application ID URI to exactly
   `<ARTIFACT_SERVER_ORIGIN>/mcp` and add a delegated scope, for example
   `access`. MCP clients send that URL as the RFC 8707 `resource` parameter, and
   Entra refuses a `resource` that does not match the scope's application
   (`AADSTS9010010`). An HTTPS Application ID URI must use a domain verified in
   the tenant.
3. Configure the issuer and the Entra-specific values:

   ```sh
   ARTIFACT_SERVER_OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0
   ARTIFACT_SERVER_OIDC_CLIENT_ID=<application-client-id>
   ARTIFACT_SERVER_OIDC_CLIENT_SECRET_FILE=/run/secrets/oidc-client-secret
   ARTIFACT_SERVER_OIDC_SUBJECT_CLAIM=oid
   ARTIFACT_SERVER_OIDC_MCP_AUDIENCE=<application-client-id>
   ARTIFACT_SERVER_OIDC_MCP_SCOPES=<ARTIFACT_SERVER_ORIGIN>/mcp/access
   ```

   Entra v2.0 access tokens always name the client ID in `aud`, and record the
   granted scope as `access` in `scp`. Its `sub` differs for every app
   registration, while `oid` identifies the person across the tenant, so a later
   move to another registration keeps every membership. Do not use `upn`,
   `preferred_username`, or `email`: Entra lets them change and reassigns them.
   Choose the subject claim before the first login: changing it later creates
   new bindings.
4. Entra offers no dynamic client registration. Give agents the client ID, and
   add each client's loopback redirect URI to the app registration. For Claude
   Code, for example:

   ```sh
   claude mcp add --transport http --client-id <application-client-id> \
     --client-secret --callback-port 33418 artifact-server <ARTIFACT_SERVER_ORIGIN>/mcp
   ```

   with `http://localhost:33418/callback` registered as a web redirect URI.

Entra access tokens carry no `email` and no `email_verified`, and its userinfo
endpoint accepts only Microsoft Graph tokens. A person is therefore recognized
on `/mcp` after signing in through the browser once; a first contact through
MCP alone is refused by the admission rules above.

### Use Okta

An Okta custom authorization server puts the person's login in the access
token's `sub` and the stable user ID in `uid`, while the ID token's `sub` is
that user ID. Add a `uid` claim with the value `user.id` to the ID token, and
set `ARTIFACT_SERVER_OIDC_SUBJECT_CLAIM=uid` so both paths bind the same
person. Set `ARTIFACT_SERVER_OIDC_MCP_SCOPES` to the custom scope the agents
must request; without `scopes_supported`, some clients send no `scope`, and
Okta refuses such a request unless the authorization server has a default
scope.

### Manage access with issuer groups

By default an administrator admits each person by hand, and only the bootstrap
administrator email signs in to an empty installation. A generic OIDC
installation can instead take admission and roles from the issuer's group claim,
so access is managed where people already are:

| Setting | Helm value | Meaning |
| --- | --- | --- |
| `ARTIFACT_SERVER_OIDC_MEMBER_GROUPS` | `identity.oidcMemberGroups` | Groups whose people are admitted as members. |
| `ARTIFACT_SERVER_OIDC_ADMINISTRATOR_GROUPS` | `identity.oidcAdministratorGroups` | Groups whose people are admitted as administrators. |
| `ARTIFACT_SERVER_OIDC_GROUPS_CLAIM` | `identity.oidcGroupsClaim` | The claim that lists a person's groups. Defaults to `groups`. |

The environment variables take comma-separated lists; the Helm values take YAML
lists. Names are trimmed and compared exactly, including case. The policy is on
when either list names a group, and both lists require the OIDC issuer and
client. With none of these set, nothing changes.

While the policy is on, every browser sign-in and every MCP access token is
checked against it. The email must still be verified. Then:

| The sign-in reports | An active member | Anyone else |
| --- | --- | --- |
| An administrator group | Is or becomes an administrator | Is admitted or restored as an administrator |
| A member group, no administrator group | Is or becomes a member | Is admitted or restored as a member |
| A groups claim with no configured group | Is deactivated and refused | Is refused |
| No groups claim at all | Keeps their role and status | Is refused |

Admitting or restoring someone also needs the provider to send
`email_verified` exactly `true`. Group roles cannot be combined with
`ARTIFACT_SERVER_OIDC_AUTO_ADMIT=true` or
`ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS`; startup refuses the combination.

Deactivation also ends the person's sessions and revokes their personal API
keys. Someone deactivated this way returns as the same member when they rejoin
a group. The bootstrap administrator email admits no one under the policy.

A missing claim is not an empty list: a token without the claim tells the
server nothing about groups, so it changes nothing. Make sure the claim reaches
every token you want to change access.

Two rules always win over the groups:

- The last active administrator is never demoted or deactivated by groups.
  They keep their role and can still sign in. Add someone else to the
  administrator group, let them sign in once, and the next sign-in of the
  former administrator applies their groups.
- In local-owner mode, the local administrator never changes.

The groups are the only source of admission, role, and reactivation. In
**Settings → Members**, the page says so, and the server refuses admitting
people, changing roles, and reactivating members (`409 IDENTITY_CONFLICT`).
Renaming and deactivating still work. Deactivation cuts someone off at once,
but if their groups still admit them, their next sign-in restores them; remove
them from the groups to keep them out.

An open browser session follows its member's current role, but the issuer is
consulted only at sign-in and on MCP calls, so a group change reaches that
session through the person's next sign-in or MCP call, or the next directory
sync.

The browser reads the claim from the ID token. MCP reads it from the access
token, or from the userinfo response when the token carries no email and
userinfo reports the claim. A claim that is present but is not a list of
strings fails the sign-in as a provider error. Because MCP checks groups on
every call, give the access token both the email and the groups claim; a lean
token sends each call to userinfo.

In Keycloak:

1. Create the groups, for example `artifact-users` and `artifact-admins`, and
   add people to them.
2. In the client scope the Artifact Server client uses (the dedicated scope is
   fine), add a mapper of type **Group Membership** with token claim name
   `groups`, **Full group path** off, and **Add to ID token**,
   **Add to access token**, and **Add to userinfo** on. With the full path on,
   the claim says `/artifact-admins` and must be configured that way, and the
   directory sync below cannot be used.
3. Configure the server:

   ```sh
   ARTIFACT_SERVER_OIDC_MEMBER_GROUPS=artifact-users
   ARTIFACT_SERVER_OIDC_ADMINISTRATOR_GROUPS=artifact-admins
   ```

`artifactserver config check` reports the active policy under
`configuration.oidcGroupRoles`.

### Sync members from a Keycloak directory

Group roles act when someone signs in. To have members exist before their first
sign-in, and to remove leavers without waiting for them to come back, also sync
the Keycloak directory:

```sh
artifactserver maintenance sync-directory --once --mode external-storage
```

One pass reads every configured group completely, then makes the installation's
human members match it:

- each enabled user with a verified email in an administrator group becomes an
  administrator, and in a member group a member;
- missing people are admitted, deactivated ones are restored, and roles are
  changed where they differ;
- every other active member is deactivated, which ends their sessions and
  revokes their personal API keys. Service API keys are not touched;
- the last active administrator and the local-owner administrator are never
  demoted or deactivated. The pass counts them as `retained`.

The pass reads the whole directory before it writes anything, and it stops with
a non-zero exit and changes nothing when:

- a configured group does not exist or reports no members. A group that is
  really empty must be removed from the configuration;
- the token request or any admin request fails, times out, or redirects;
- pages repeat members already read;
- no enabled user with a verified email remains.

Only an empty page ends a group's read, so a proxy that serves shorter pages
cannot end it early. The sync never follows redirects, so its client secret
reaches only the discovered token endpoint. A successful pass prints one JSON
line:
`{"groups":2,"directoryUsers":40,"admitted":1,"reactivated":0,"roleChanged":0,"deactivated":0,"retained":0,"unchanged":39,"skipped":0}`.
Display names come from first and last name, else the username, else the email;
an existing member keeps its display name. Synced members bind to their OIDC
subject at their first sign-in, by verified email, exactly as other members do.

| Setting | Helm value | Meaning |
| --- | --- | --- |
| `ARTIFACT_SERVER_OIDC_DIRECTORY_PROVIDER` | `identity.oidcDirectoryProvider` | `keycloak`, the only provider. The chart defaults it. |
| `ARTIFACT_SERVER_OIDC_DIRECTORY_CLIENT_ID` | `identity.oidcDirectoryClientId` | The confidential client the sync authenticates as. |
| `ARTIFACT_SERVER_OIDC_DIRECTORY_CLIENT_SECRET` or `_FILE` | `secret.keys.oidcDirectoryClientSecret` | Its client secret. |

These settings require the group lists above, and the issuer must have the form
`<base>/realms/<realm>`; the admin API is then `<base>/admin/realms/<realm>`.
The sync obtains a token with the client-credentials grant at the issuer's
discovered token endpoint.

In Keycloak, create a separate client for the sync:

1. Create an OpenID Connect client such as `artifact-server-directory` with
   **Client authentication** on and **Service accounts roles** on. Turn off the
   standard and direct-access flows; it never signs anyone in.
2. Under **Service account roles**, assign only the `realm-management` client
   roles `view-users` and `query-groups`.
3. Store the client secret in the Kubernetes Secret and name its key in
   `secret.keys.oidcDirectoryClientSecret`.

The configured groups are looked up by exact name among top-level groups.

The Helm chart enables the `<release>-sync-directory` CronJob as soon as
`identity.oidcDirectoryClientId` is set. It runs every ten minutes by default
(`directorySync.schedule`), never overlaps itself, and uses the same image,
service account, security context, environment, and Secret mounts as the
staging cleanup. Only this CronJob receives the directory client secret and
the `ARTIFACT_SERVER_OIDC_DIRECTORY_*` settings; serving pods never do. It
holds one Postgres connection while it runs, so raise
`configuration.postgresConnectionBudget` by one. `config check` in the CronJob
reports the directory under `configuration.oidcDirectory`.

A pass writes to storage directly. A server replica may keep serving a cached
session for up to its authentication cache lifetime after the pass deactivates
that member.

## Back up the installation

Back up metadata and artifact files as one coordinated recovery set. Use the procedure in the selected deployment guide.

Do a restore test before the first production release. Then repeat the test after a storage or deployment change.
