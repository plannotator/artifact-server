# Artifact Server Helm chart

This chart runs Artifact Server on Kubernetes. It installs the application only.
Postgres, object storage, DNS, TLS certificates, and an Ingress or Gateway must
already exist.

## Supported versions

- Helm 4.2.x is the release baseline.
- Kubernetes 1.34, 1.35, 1.36, and 1.37 are supported by this chart version.
- The chart uses stable chart API `v2`. Chart API `v3` is still experimental.

The chart may render with other versions, but that is not a support claim.

## Required setup

Create one namespace Secret with the API token and Postgres URL. Add the S3 keys
only when the deployment does not use workload identity.

```sh
kubectl --namespace artifact-server create secret generic artifact-server-runtime \
  --from-file=api-token=/secure/artifact-server/api-token \
  --from-file=database-url=/secure/artifact-server/database-url \
  --from-file=s3-access-key-id=/secure/artifact-server/s3-access-key-id \
  --from-file=s3-secret-access-key=/secure/artifact-server/s3-secret-access-key
```

Keep credentials out of Helm values. Set `secret.name` and the key names instead.
If an external secret manager changes the Secret, update
`secret.rolloutChecksum` to its non-secret version or checksum so the Deployment
restarts in a controlled rollout.

The `api-token` Secret value is the installation bootstrap service key. Generate
it in `as_key_key_<id>_<secret>` form. Artifact Server persists it as an
ordinary visible, revocable managed key on first startup and refuses a new key
id after installation identity exists.

Create a values file containing the installation identity, origins, bucket,
region, released image repository and digest, and Secret reference:

```yaml
image:
  repository: ghcr.io/plannotator/artifact-server
  digest: sha256:replace_with_release_digest

configuration:
  installationId: team-example
  bootstrapAdministratorEmail: admin@example.com
  applicationOrigin: https://artifacts.example.com
  contentDomain: content.example.net
  postgresConnectionBudget: 22
  postgresPoolSize: 10
  s3:
    bucket: artifact-server-team-example
    region: us-east-1

identity:
  oidcClientId: artifact-server
  oidcIssuer: https://idp.example.com/realms/main

secret:
  name: artifact-server-runtime
  rolloutChecksum: secret-version-1
  keys:
    s3AccessKeyId: s3-access-key-id
    s3SecretAccessKey: s3-secret-access-key
```

Install with Helm 4:

```sh
helm upgrade --install artifact-server ./packaging/helm/artifact-server \
  --namespace artifact-server \
  --create-namespace \
  --values artifact-server-values.yaml \
  --rollback-on-failure \
  --wait

helm test artifact-server --namespace artifact-server --logs
```

The pre-install and pre-upgrade migration Job must succeed before the
Deployment changes. Successful migration Jobs are removed. Failed Jobs remain
for inspection and are removed before the next Helm attempt.

The migration Job runs as the namespace's default service account unless you set
`migration.serviceAccountName`. Set it when the Job needs the same cloud
identity as the server, for example with `configuration.postgresAuth: rds-iam`
(see [Migration Job identity](#migration-job-identity)). The migration Job, the
cleanup and directory-sync CronJobs, and the chart test pod follow the
Deployment's `nodeSelector`, `tolerations`, and `priorityClassName`, so a
cluster that keeps workloads on a tainted node pool can schedule them. They do
not inherit `affinity`: an affinity written for the serving pods, such as
anti-affinity against their labels, would also match these pods because they
share the selector labels, and could leave a migration Pending. Set
`migration.affinity`, `cleanup.affinity`, or `directorySync.affinity` for a
workload that needs one.

The chart also creates a `CronJob` that runs one bounded expired-staging cleanup
pass every 15 minutes. It uses the same image, Secret, service account, workload
identity, Postgres database, and object-store configuration as the application.
Serving Pods set the cleanup schedule to `external`, so they do not run a
second background loop. Configure or disable this trigger under `cleanup` in
the values file. Disabling it is safe only when an operator runs the same
`artifactserver maintenance cleanup-staging --once` command elsewhere.

## Routing

The Service is private `ClusterIP`. Choose one routing path:

- Enable the included Ingress and provide application and wildcard-content TLS
  Secret names.
- Leave it disabled and point an existing Ingress or Gateway at the Service.
- On a managed cluster, leave it disabled and use the provider load balancer or
  edge configuration.

Both `artifacts.example.com` and `*.content.example.net` route to the same
Service. An enabled Ingress requires the application origin to have no path or
explicit port. The two hosts remain separate registrable domains for browser
isolation.

## Workload identity

Static S3 keys are optional. For a cloud workload identity, leave both S3 key
names empty, add the provider annotations under `serviceAccount.annotations`,
and set `serviceAccount.automountServiceAccountToken` only when that identity
mechanism requires the projected Kubernetes token. The migration Job needs
that identity too whenever it talks to something that requires one; see
[Migration Job identity](#migration-job-identity).

## Migration Job identity

The serving Deployment and both CronJobs run as the release's service account
(`serviceAccount.name`, or the generated name). The migration Job does not by
default, so a cloud identity bound to that service account (EKS Pod Identity,
IRSA, GKE Workload Identity) does not reach it. That matters with
`configuration.postgresAuth: rds-iam`: the Job connects to the database before
the Deployment does, so without the identity it cannot sign a token and the
install or upgrade fails before any server starts.

Set `migration.serviceAccountName` to the serving service account:

```yaml
migration:
  serviceAccountName: artifact-server
```

The default is empty, not the release's service account, because of when the
Job runs. Helm and Argo CD run a `pre-install` hook before they create the
release's other resources, so with `serviceAccount.create: true` the service
account does not exist yet on the first install, and a Job that names it cannot
start a pod. Upgrades are not affected, because the service account already
exists. For a first install, either create the service account and its identity
binding beforehand and set `serviceAccount.create: false`, or install once with
`migration.serviceAccountName` unset and set it from the next release on. The
second route only works with password authentication; `rds-iam` needs the first.

## RDS IAM database authentication

On Amazon RDS for PostgreSQL or Aurora PostgreSQL, the application can sign a
short-lived IAM authentication token for each new database connection instead
of holding a long-lived database password. Set:

```yaml
configuration:
  postgresAuth: rds-iam
```

Then the `database-url` Secret value carries no password. It names the user,
the RDS endpoint, and the database, and must request TLS and verify the server
certificate:

```
postgres://artifact_server_app@mydb.abc123.us-east-1.rds.amazonaws.com:5432/artifactserver?sslmode=verify-full
```

The server takes the AWS region from the endpoint host name, as in
`us-east-1` above, so nothing else needs to be set. Only a custom DNS name that
does not name a region needs the pod to have `AWS_REGION` (or
`AWS_DEFAULT_REGION`) set to the RDS instance's region; the chart has no value
for extra environment variables, so set it through your platform's workload
identity or admission configuration. The server also rejects a URL that has a
password, no user, `sslmode` other than `require`, `verify-ca`, or `verify-full`,
or a `host`, `port`, `user`, or `password` query parameter.

Before you switch, do all of the following:

- Enable IAM database authentication on the RDS instance.
- Create the database user and grant it the `rds_iam` role, for example
  `CREATE USER artifact_server_app WITH LOGIN; GRANT rds_iam TO artifact_server_app;`
  and grant it the privileges the application needs on its database. A user
  with `rds_iam` can no longer sign in with a password.
- Give the pod an AWS identity, such as EKS Pod Identity or IRSA, whose policy
  allows `rds-db:connect` on
  `arn:aws:rds-db:<region>:<account>:dbuser:<db-resource-id>/<database-user>`.
  The pod gets its credentials from the AWS default provider chain, the same
  way it does for S3 under [Workload identity](#workload-identity). The
  migration Job connects too, so give it the same identity with
  `migration.serviceAccountName` ([Migration Job identity](#migration-job-identity)).
- Trust the RDS certificate authority. The release image ships the Amazon RDS
  global CA bundle at `/usr/local/share/ca-certificates/aws-rds-global-bundle.pem`;
  set `NODE_EXTRA_CA_CERTS` to that path if your chart values or image do not.

A token is valid for 15 minutes and only matters when a connection opens. The
server signs a new one every 5 minutes and keeps the previous one if signing
fails, so a brief credentials outage does not drop traffic. If the first token
cannot be signed, the process fails at startup and readiness stays false.
Rotating the database password is no longer needed, because there is none.

## WorkOS authentication

Private-team deployments require exactly one browser identity provider. To use
WorkOS, set `identity.workosClientId`, `identity.workosIssuer`, and
`secret.keys.workosApiKey`. `identity.workosIssuer` is the exact HTTPS AuthKit
origin for this environment, and `secret.keys.workosApiKey` names a key in the
existing Kubernetes Secret. The chart rejects a partial WorkOS configuration.

## OIDC authentication

An installation that already runs its own OpenID Connect provider can use it for
browser login instead of WorkOS. Set `identity.oidcIssuer` to the exact issuer
URL and `identity.oidcClientId` to the registered client. The issuer must be an
HTTPS URL with no query or fragment. The redirect URI to register with the
provider is `configuration.applicationOrigin` followed by `/auth/callback`.

`secret.keys.oidcClientSecret` is optional, because a public client using PKCE
alone is valid; when set, it names a key in the existing Kubernetes Secret and
the chart mounts it as a file. `identity.oidcScopes` overrides the default
`openid email profile`. The chart rejects a partial OIDC configuration, and an
OIDC client secret or scope list without an issuer and client.

Browser login requires an active membership by default. To let the configured
issuer admit new people as members on their first browser login, enable
`identity.oidcAutoAdmit` (default `false`). Automatic admission needs an ID token
whose `email_verified` claim is exactly `true`. Leave
`identity.oidcAllowedEmailDomains` at its default empty list to admit every person
the issuer signs in, or list exact email domains for new members:

```yaml
identity:
  oidcIssuer: https://idp.example.com/realms/main
  oidcClientId: artifact-server
  oidcAutoAdmit: true
  oidcAllowedEmailDomains:
    - example.com
    - example.org
```

Domains are matched case-insensitively against the complete email domain; wildcards
and implicit subdomain matches are unsupported. The chart rejects enabled
automatic admission or a nonempty domain list without an OIDC issuer and client.
The rendered variables are `ARTIFACT_SERVER_OIDC_AUTO_ADMIT` and
`ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS`.

The bootstrap administrator must sign in first. Automatic admission grants only
the member role and never reactivates a deactivated member. Existing members keep
their roles and may sign in from outside the domain list. Only OIDC browser login
admits automatically; MCP bearer tokens and WorkOS keep explicit admission.
Microsoft Entra ID does not send `email_verified` by default, so on Entra nobody
is admitted automatically. See `docs/deployment.md` for the full rule.

The same issuer also protects the MCP endpoint: agents may present an end-user
access token instead of an API key, and the server binds each call to the person
who obtained it. Such a token must name `configuration.applicationOrigin`
followed by `/mcp` in `aud`, which the provider produces from an audience mapper
or an RFC 8707 resource indicator.

`identity.oidcMcpAudience` replaces that audience for a provider that names
something else, `identity.oidcMcpScopes` lists the scopes MCP clients must
request, and `identity.oidcSubjectClaim` changes the claim that binds a person
from `sub` to a stable identifier such as `oid` or `uid`; mutable claims such as
`email` or `upn` fail startup. `identity.oidcMcpAudience` requires an MCP API
scope in `identity.oidcMcpScopes`. Microsoft Entra ID uses all three; see the
deployment guide.

Access can also follow the issuer's groups instead of manual admission. Set
`identity.oidcMemberGroups`, `identity.oidcAdministratorGroups`, or both to
lists of exact group names, and `identity.oidcGroupsClaim` when the claim is not
called `groups`:

```yaml
identity:
  oidcClientId: artifact-server
  oidcIssuer: https://idp.example.com/realms/main
  oidcMemberGroups: [artifact-users]
  oidcAdministratorGroups: [artifact-admins]
```

Every sign-in and every MCP token then admits the person with the role their
groups grant, changes that role when the groups change, and deactivates the
member when no listed group remains. A token without the groups claim changes
nothing, and the last active administrator is never demoted or deactivated.
Settings then refuses manual admission, role changes, and reactivation. The
values are unset by default, and the
chart rejects them without an OIDC issuer and client, a claim name without a
group list, and group names containing commas. See the deployment guide for the
issuer side.

With Keycloak, a directory sync can also admit group members before they ever
sign in, and deactivate leavers without waiting for them to return. Set
`identity.oidcDirectoryClientId` to a confidential client with service accounts
on, and `secret.keys.oidcDirectoryClientSecret` to the Secret key holding its
client secret. `identity.oidcDirectoryProvider` defaults to `keycloak`, the only
provider. The chart then adds the `<release>-sync-directory` CronJob, which runs
`maintenance sync-directory --once` on `directorySync.schedule` (every ten
minutes by default) with `concurrencyPolicy: Forbid`, and counts one more
Postgres connection against `configuration.postgresConnectionBudget`. Only that
CronJob mounts the directory client secret and receives the directory settings.
The chart rejects directory values without the OIDC issuer, client, and group
lists, and a client ID without its secret key.

```yaml
identity:
  oidcIssuer: https://idp.example.com/realms/main
  oidcClientId: artifact-server
  oidcMemberGroups: [artifact-users]
  oidcAdministratorGroups: [artifact-admins]
  oidcDirectoryClientId: artifact-server-directory
secret:
  keys:
    oidcDirectoryClientSecret: oidc-directory-client-secret
configuration:
  postgresConnectionBudget: 23
```

Every pod sets `enableServiceLinks: false`. A release named `artifact-server`
would otherwise receive `ARTIFACT_SERVER_PORT=tcp://...` from its own Service,
which the server reads as its listening port.

One installation has one browser-login provider. The chart rejects values that
configure neither provider or configure WorkOS and OIDC together.

## NetworkPolicy

NetworkPolicy is disabled by default. Standard Kubernetes policies cannot allow
external services by DNS name, so the chart cannot safely invent rules for a
managed database, bucket, WorkOS, or an OTLP collector. Operators can enable the
template and provide exact native `ingress` and `egress` rules for their CNI and
network. An empty enabled rule set is default-deny.

## Scaling and resources

The default is two replicas with a PodDisruptionBudget and preferred spreading
across nodes. Each serving replica has a bounded Postgres pool sized by
`configuration.postgresPoolSize` (default 10 connections); the migration Job
and cleanup CronJob each require one additional connection. The chart rejects
a replica count and pool size combination that exceeds
`configuration.postgresConnectionBudget`. Horizontal autoscaling is
intentionally not included until measured capacity defines safe thresholds.

The default request is `100m` CPU and `256Mi` memory. Treat it as a starting
request, observe the workload, and adjust `resources`. The chart does not set a
CPU limit by default.

## Uninstall and durable state

`helm uninstall` removes Artifact Server workloads. It does not remove the
external Secret, Postgres database, bucket, DNS, or TLS certificates. Back up
Postgres and the complete object prefix as one installation before destructive
provider operations.
