# Artifact Server

**Product and architecture proposal**
**Status:** Decision draft
**Date:** August 15, 2026

Artifact Server publishes finished browser files and gives each published item a stable link and saved history. It accepts a complete client-side site or one ordinary file. It does not build source code or run backend code for an artifact.

The first release supports both a direct local owner and a private team on one server or Kubernetes. Later deployment releases add Cloudflare and direct AWS and GCP packages without changing the artifact, version, access, or MCP contracts. Azure teams use the Kubernetes release on AKS.

## Product summary

| Question | Decision |
| --- | --- |
| What does it publish? | Finished HTML, CSS, JavaScript, images, fonts, and other files needed by a client-side site, or one ordinary file such as an image, PDF, audio recording, video, text file, or ZIP archive. |
| What does a user or agent select? | One actual file or one finished directory. Public API and MCP arguments do not contain raw HTML, CSS, JavaScript, Markdown, or base64-wrapped file contents. The publishing client handles the upload details. |
| What does it execute? | Only code that a browser can run. Artifact Server does not install packages, compile source code, run Node.js or Python for an artifact, connect an artifact to a database, execute server functions, or perform server-side rendering. |
| How are files displayed? | Artifact Server sends the correct HTTP headers and lets the browser handle formats it already understands. The review interface may present an exact-version image or video through native browser elements, and renders declared Markdown files in the browser with a formatted Preview, the original Source, highlighted fenced code, Mermaid diagrams, and review comments. The first release has no other custom document renderer, media decoder, converter, thumbnail service, ZIP extractor, or syntax-highlighting interface for standalone source files. |
| How is work organized? | One installation represents one person, team, or company. It contains projects, and every artifact belongs to one project. A new installation creates a default project. There is no organization switcher or separate Artifact Store object. |
| What is an artifact? | One published item in a project, with a stable ID, access setting, optional tags, current version, and immutable saved versions. |
| Who can read it? | Three settings: account required, public link, or restricted. On a standalone installation, account required means every person admitted to that one installation may read it. A public link opens only the current version; history and comparisons remain account-required. Restricted limits the artifact to its owner and the installation's administrators. |
| Who can change it? | Every admitted human member of the installation. A service principal can perform only the actions granted to its API key. |
| How do agents use it? | Through MCP, the CLI, or the normal HTTP API. They share the same product operations and permissions. The `artifact-server` Agent Skill routes artifact work to the CLI or MCP and loads separate server-operation instructions only for explicit administrator work. |
| How does an agent hear about feedback? | A person sends one comment thread or every open thread on a version to a connected agent. Sending is consumptive: the sent annotations leave the normal views, and they come back only if the bundle cannot be delivered. Agents connect outward and poll for work; Artifact Server never calls out to an agent. |
| Where does it run? | Direct local, one server, and Kubernetes are first-release targets. Cloudflare and official AWS and GCP installers follow the same container and storage contracts. Azure teams use Helm on AKS; there is no separate Azure installer. |
| What stays outside it? | Building source code, artifact backends, workspace collaboration, and general-purpose Git hosting. Plannotator owns its workspaces and their review records; Artifact Server stores comment threads on its own artifact versions. |

## Supported content

Artifact Server accepts a complete directory of finished client-side files or one ordinary file.

| Content | First-release behavior |
| --- | --- |
| Static site or client-side application | Serve the published directory without rebuilding it. |
| HTML | Open in the browser. |
| Image | Let the browser display it. |
| PDF | Let the browser display or download it. |
| Audio or video | Let the browser play it and support byte-range requests. |
| Markdown | Send the correct text type and keep the original bytes. Review renders declared `text/markdown` files in the browser when opened, with Preview and Source views, highlighted code, Mermaid diagrams, and exact-version comments. Nothing is converted on the server. |
| Text, JSON, and source code | Send the correct text type. No custom renderer or syntax highlighting. |
| ZIP, office document, or unknown file | Download it. |

The server supports `GET`, `HEAD`, byte ranges where applicable, a stable `ETag`, an explicit media type, `X-Content-Type-Options: nosniff`, and a safe `Content-Disposition`. It does not transcode, inspect, repair, or execute uploaded media and documents.

The authenticated Review presents a selected image or video from one exact immutable version through native browser elements. A dedicated same-origin media route supplies typed image or video bytes only to an authorized matching subresource destination, supports ranged video playback, and rejects top-level document navigation. The download-only application route and version-scoped content origins keep their existing security roles. See [Image and video previews](./media-preview-spec.md).

Review provides **Download** in standard and full-screen modes. For an artifact with one file, it downloads the original file. For an artifact with multiple files, it downloads a ZIP that preserves every path and byte from the selected immutable version. The server streams the archive; the browser does not rebuild or hold all source files in memory. Downloading does not change the selected version or open another Review panel.

Client-side sites may load scripts, styles, fonts, images, and data from other websites. Normal browser rules still apply. A remote service must allow the artifact's origin, and a private network may block internet access. Artifact Server does not copy dependencies loaded from other websites.

## Project, artifact, and version model

One installation represents one person, team, or company. It contains projects. An artifact belongs to one project and keeps one identity over time. A version is one immutable saved manifest and its referenced file bytes.

The core records are:

- **Project:** stable ID, installation ID, name, creation time, and archive state.
- **Artifact:** stable ID, project ID, name, access setting, zero to 20 tags, current version, created time, and deletion state.
- **Version:** stable ID, artifact ID, version number, canonical manifest digest, entry file, routing mode, publisher, and created time.
- **Manifest entry:** normalized path, byte length, media type, SHA-256 fingerprint, and file disposition.
- **Blob:** immutable file bytes addressed internally by SHA-256 fingerprint.
- **Action record:** publish, restore, access change, tag change, or deletion with the responsible principal and idempotency key when applicable.

Tags are optional artifact metadata for exact filtering. The server trims whitespace,
normalizes Unicode, folds case, removes duplicates, sorts the result, and stores no more
than 20 tags of 40 characters each. Tags apply to the artifact, not to one saved version,
so publishing or restoring a version does not change them. Replacing the complete tag set
is an authorized, idempotent, audited metadata operation. The first release does not add
tag categories, nesting, per-version tags, or a separate tag-management system.

### Project rules

- A new installation creates one default project. Local publishing selects it automatically.
- Every artifact belongs to exactly one project. An artifact cannot move between installations.
- Projects use the installation's existing membership group. The first release has no project-specific members, roles, or access-control lists.
- Every admitted human installation member may read and manage project artifacts. Service credentials are limited by their explicit capabilities.
- Project identity is enforced by the repository, authorization service, uploads, idempotency records, browser sessions, HTTP API, MCP tools, audit records, backup, and restore.
- Archiving a project stops new artifacts and versions but preserves existing artifacts, links, history, comparisons, and immutable version bytes.
- The first release does not destructively delete a nonempty project. Project-wide deletion needs a separate retention and recovery decision.
- A project is a logical database and authorization boundary. It does not require a separate filesystem, bucket, database, Git service, Artifact Store, or Namespace object.

Existing installations migrate into one default project without changing installation, artifact, version, manifest, action, or content identities.

### Portable path rules

Every manifest path uses a normalized, relative POSIX path.

- Reject absolute paths, `.` and `..` segments, `.git` path components, backslashes, NUL characters, empty segments, and percent-encoded path separators.
- Reject symlinks, device files, sockets, and other special filesystem entries.
- Reject two paths that collide after Unicode normalization or case folding.
- Require the entry file to be one of the manifest paths.
- Resolve requests only through the manifest. Never join an untrusted request path directly to a storage directory.

The canonical manifest includes the sorted paths, each file fingerprint and size, the entry file, routing mode, and serving metadata. Its digest identifies the complete saved version, not just its individual blobs.

### Publishing and retry behavior

Each intentional publish uses a new idempotency key and creates a new version, even when its manifest matches an earlier version. Retrying the same publish with the same key and input digest returns the original result and never creates another version. Reusing the key with different input is rejected.

A publish that moves the current-version pointer states which version it started from. If another publish moved the pointer first, the server returns a conflict and the actual current version. It never silently overwrites newer work.

Restoring an earlier version moves the current-version pointer to that existing version and records a restore action. It does not modify the version or create duplicate file bytes.

## Links, site routing, and browser isolation

The application and published content never share an origin.

- The **application origin** handles login, MCP, artifact metadata, mutations, and stable artifact links.
- A **version content origin** serves one immutable artifact version and has no mutation endpoints.

Every version receives a unique content hostname, for example:

```text
https://app.example.com/artifacts/ARTIFACT_ID
https://VERSION_TOKEN.content.example.net/
```

Every successful publication returns three links with distinct jobs. `review` is
the primary human handoff: a durable application-origin review URL naming the
exact project, artifact, and version with focus view active, normal team
authentication, and commenting available. `artifact` is the stable current-version
link. `version` is the immutable raw content URL. The review URL contains no
content bootstrap token or credential. MCP publication results tell agents to
give the review URL to the user first and mention the raw URL second when useful;
HTTP and the CLI return the same link object.

The stable application link resolves the current version, checks access, and opens the exact version origin. A local installation uses a unique `*.localhost` hostname. Hosted and external-storage installations require wildcard DNS and a wildcard certificate for the content domain.

One origin per version provides four properties:

1. Root-relative assets such as `/assets/app.js` stay inside the correct version.
2. A service worker installed by one version cannot control a later version.
3. Public immutable files can be cached without mixing versions.
4. JavaScript from two artifacts does not share an origin.

Each site declares one routing mode when it is published:

- **Static:** a missing path returns 404.
- **Single-page application:** an HTML navigation request for a missing path returns the entry HTML file. Missing scripts, styles, images, and other assets still return 404.

## Reading account-required content

An account-required site must authorize its HTML and every relative asset without giving artifact JavaScript the application login.

1. The stable application link checks that the viewer belongs to the installation.
2. It creates a short-lived, single-use bootstrap token bound to one project, artifact, version, content hostname, and viewer.
3. The version content origin exchanges that token for a host-only, `Secure`, `HttpOnly` content cookie and redirects to a clean URL. Direct loopback HTTP uses a host-only `HttpOnly` cookie without `Secure` because browsers reject a `Secure` cookie on `*.localhost`.
4. The cookie is valid only for that immutable version origin and read-only `GET` and `HEAD` requests.
5. The content origin has no endpoint that can change application or artifact data.

Private responses are not stored in a shared CDN cache in the first release. The current public version may use immutable CDN caching.

The embedded Review viewer does not rely on this top-level cookie. For a private
or historical multi-file version, the authenticated application issues a
short-lived preview lease bound to the exact project, artifact, version, and
viewer. The opaque lease is carried in a dedicated content hostname and permits
only read requests for paths in that immutable version. Review injects that
origin as the document base, so relative assets load without exposing an
application session or granting cross-version access. Raw links continue to use
the bootstrap and content-cookie flow above.

Publishing a new current version or changing a public artifact back to account required stops new unauthenticated origin requests to the previous public version and purges supported CDN caches. It cannot revoke bytes that someone already downloaded or copied while the version was public. The interface must say this before making an artifact public.

## Browser security contract

Published code is untrusted.

- Application cookies are host-only. They are never scoped to the content domain.
- Cookie-authenticated application mutations require a CSRF token and reject the content origin using `Origin` and Fetch Metadata checks.
- The application does not grant credentialed CORS access to a content origin.
- The content origin exposes only read-only artifact files and the private-content bootstrap exchange.
- OAuth callbacks and MCP authorization remain on the application origin.
- Published responses set explicit media types and `X-Content-Type-Options: nosniff`.
- Tests include a malicious artifact that attempts forms, fetches, frames, service workers, and cross-origin requests against the application.

A separate registrable content domain is required for hosted and external-storage deployments. Local development uses isolated `*.localhost` hosts. A same-site subdomain of the application domain is not the supported security boundary.

## Access and mutation policy

The three access settings control reading:

1. **Account required:** every admitted member of this standalone installation may read the artifact. This is the default.
2. **Public link:** no account is required. Anyone who can reach the server and has the link may read it.
3. **Restricted:** only the artifact's owner, the person who created it, and the installation's administrators can find, read, or manage it. Other members and service principals see it nowhere, and every request answers exactly as for an artifact that does not exist. Only the owner or an administrator can switch an artifact to or from restricted. The switch ends other people's open content sessions at once, and every later content read re-checks who holds the session. A restricted artifact never has a public link and is never copied to Git history; restricting one that was copied deletes the copy. When an owner is deactivated the artifact stays restricted, and an administrator can hand it to another active member. See [decision 0035](decisions/0035-artifact-owner-and-restricted-access.md).

The installation is the trust boundary for every artifact except a restricted one, whose boundary is its owner and the administrators. Every artifact read passes one application-layer visibility gate, so a surface added later cannot show a restricted artifact by default.

A public link removes sign-in. It does not open a firewall, create a tunnel, or put a private server on the internet. An administrator can disable public links for the installation.

Public links use unpredictable identifiers and send `X-Robots-Tag: noindex, nofollow` by default. They are unlisted, not secret: anyone who obtains the link can copy and redistribute it, and search-engine directives are not access control.

The public link opens only the artifact's current version. Version lists, comparisons, and earlier saved versions remain account-required. When a new version becomes current, the old public version is removed from supported CDN caches and stops serving to new unauthenticated origin requests. Copies already downloaded or retained elsewhere cannot be recalled.

An installation administrator has one **Public links** screen that lists every active public-link artifact across all projects with bounded cursor pagination. Each row identifies the project, artifact, current version and save time, and public URL. The administrator can make one row or a selection of at most 100 rows account-required. Selection controls distinguish the visible page from all pages loaded so far and claim installation-wide selection only after the final page is loaded. Each item uses the ordinary visibility operation with the current version observed by the administrator, its own idempotency key, and the normal action record. A stale or failed item does not prevent other items from succeeding; the interface reports each failure and can retry it with the required current-version refresh. Successful items stop authorizing new public origin requests, while the interface continues to state that downloaded or externally cached copies cannot be recalled.

The mutation policy is separate from the read settings. A restricted artifact narrows every row below to its owner and administrators:

| Action | Admitted human member | Scoped service principal |
| --- | --- | --- |
| Read account-required artifact | Yes | Only with read capability |
| Publish a new version | Yes | Only with publish capability |
| Restore a version | Yes | Only with management capability |
| Change account required/public link | Yes | Only with management capability |
| Delete the artifact | Yes | Only with management capability |

An interactive agent acts as the signed-in person. An API key belongs to one named user or service principal, one installation, an expiry and revoke state, and explicit capabilities. Rotating a key replaces its credential record and secret without changing that principal or the administrator who authorized it. A key with artifact access can use any project in that installation; projects do not add a second access-control list. Every mutation records the effective principal and, when present, the human who authorized the agent connection.

## Versions, comparisons, and optional Git handoff

Comparisons use the primary version manifests, not Git.

- Compare normalized manifest paths to report files added, removed, or changed.
- Detect a rename only when an added path and removed path have the same fingerprint.
- For bounded text files, show a line comparison.
- For binary files, report the old and new size and fingerprint and provide links to both versions.
- The first release has no image comparison interface, PDF comparison, media analysis, or archive inspection.

Git handoff is an optional private copy. Deployment configuration makes a
provider available; it does not select data. The provider is off by default on
every deployment, there is no automatic provider choice, and Git never supplies
the files used to render an artifact.

| Configuration | Behavior |
| --- | --- |
| `off` or absent | Normal Artifact Server behavior with no Git implementation, credential, binding, or provider request. This is the default. |
| `cloudflare-artifacts` | Makes one exclusive, pre-created Cloudflare Artifacts namespace available through a Workers binding or the REST API. It creates no repository until an administrator enables a project. |

Every project has one durable Git-history switch, and it starts off. A project
administrator can review a current-inventory estimate and explicitly turn the
switch on for that project. There is no installation-wide selection mode,
inheritance rule, or automatic enablement for future projects. Browser, HTTP,
and MCP use the same authorized and naturally idempotent project operation.
Provider account, namespace, credentials, copy limits, and optional logical
copied-byte budget remain deployment configuration.

Each artifact, including a single-document artifact, receives its own private
repository only when its first history job runs. Each saved version maps to at
most one Git commit. Enabling a project after versions exist backfills every
unmapped version in that project asynchronously and resumes after failure. A
project checkout command may clone those independent repositories as sibling
folders; it does not turn the project into a repository or source of truth.

Disabling a project or provider stops applicable mirror work without deleting
repositories or durable mappings; re-enabling the same project and provider
resumes. Changing the persisted provider account or namespace after repositories
exist requires an explicit migration rather than interpreting configuration as
permission to move or delete data.

Permanent removal uses an operator-only `artifactserver history purge`
plan/apply command with exact installation-ID confirmation. It is resumable,
does not delete primary artifact data or the provider namespace, and is not
available through HTTP, MCP, or the member application.

Authenticated HTTP and MCP capability discovery separately reports provider
state (`disabled`, `checking`, `available`, `degraded`, `misconfigured`, or
`migration-required`) and project state (`disabled`, `waiting`, `backfilling`,
`ready`, `degraded`, or `budget-limited`). It exposes no credentials or
repository coordinates, and optional Git health never makes application
readiness fail.

An estimate shows repositories, versions, operations, copied bytes, pointer
bytes, and a dated public rate card before project or all-project enablement.
Deterministic per-file and per-version copy limits leave excluded bytes in
primary storage with path, media type, size, and fingerprint pointers. An
optional logical copied-byte budget atomically pauses new provider writes in
`budget-limited` before overshoot. Estimates are guidance, not invoice
guarantees; Cloudflare bills aggregate operations and storage and has no
per-repository fee.

One Artifact Server installation environment uses one exclusive, persisted
Cloudflare account/namespace identity. The adapter has no account-wide or
namespace-delete operation. The live provider suite uses its own
`artifact-server-test-` namespace, unique run-prefixed repositories, a separate
revocable token, hard operation/storage bounds, and cleanup restricted to a
durable run manifest. This keeps an existing namespace such as `workspaces`
outside the integration's route and cleanup boundary, although Cloudflare's
control-plane token and billing remain account-wide.

A Git failure never blocks or deletes the saved version. Cloudflare Artifacts
remains optional while access is not universal. Current documented limits
include 10 GB per repository, and current pricing requires Workers Paid. The
product does not depend on Git LFS. Additional local, code.storage, or
private-remote adapters are future options, not day-one claims. The full
implementation contract is [the Git history specification](./git-history-spec.md).

## Storage commit and lifecycle

Publishing uses this order:

1. Create an expiring upload record bound to the principal and installation.
2. Upload files into a staging namespace.
3. Verify size, fingerprint, canonical path, manifest, and entry file.
4. Make immutable blobs available under their fingerprints.
5. In one database transaction, create the version, its manifest entries, the idempotency result, and the conditional current-version update.
6. When the configured provider is non-off and this project's durable Git-history switch is on, queue its optional copy after the version is committed.

The initial release deletes only expired staging uploads that were never committed. It does not automatically delete committed blobs or blobs left by a publish race. This may waste storage, but it cannot delete bytes referenced by an immutable version. A later garbage collector requires a durable lease or mark-and-sweep design with a concurrency and crash-recovery test before it is enabled.

Initial lifecycle rules:

- A committed version cannot be edited or individually deleted.
- Deleting an artifact tombstones its ID and stops all application and origin access.
- Physical blob reclamation waits for a backup-aware garbage collector.
- Automatic version expiry is not part of the initial release.
- Backup and restore must preserve installation, project, artifact, version, and action IDs.
- The one-server release requires a documented, tested database-and-blob backup and restore procedure before it is supported for teams.

## Plannotator integration

One Artifact Server installation can connect to one Plannotator organization in the first Plannotator integration release. The installation is that organization's artifact service. The administrator selects **Connect to Plannotator**, signs in to Plannotator, chooses the organization, and approves the connection. The systems store a connection record and verification keys; they do not copy users or exchange browser login cookies.

Each Plannotator project maps to one Artifact Server project. Plannotator workspaces inside that project reference its artifacts and exact versions; workspaces do not own artifact storage. Moving, unfiling, or deleting a workspace does not move or delete a project artifact.

Plannotator owns WorkOS sign-in, its organization, project and workspace records, workspace permissions, its own workspace comments, annotations, replies, review state, notifications, and agent provenance. Artifact Server owns its paired project records, artifact IDs, immutable versions, manifests, blobs, browser delivery, comparisons, artifact access settings, and the comment threads made on its own artifact versions. It does not add an organization table or a second workspace permission model.

Plannotator checks whether the caller may use the project or workspace before sending Artifact Server a short-lived, audience-restricted request. Project-library operations name the paired project and allowed action. A workspace reference may request read-only access to one artifact and exact version. That narrow access cannot list the project library or publish, restore, change visibility, or delete an artifact. A public or `link_edit` workspace therefore cannot mutate a project artifact.

Artifact Server validates the paired installation and project, scope, signature, expiration, and request ID through its normal authorization service. It never receives a WorkOS token, Plannotator browser cookie, or reusable user credential. Connected projects use the same Artifact Server project, artifact, version, storage, audit, backup, and access rules as standalone projects; there is no separate managed storage area.

To open an account-required version, Plannotator requests a single-use browser URL. Artifact Server consumes that URL, sets a short-lived, host-only, Secure, HttpOnly content session, and redirects to the clean version address. The artifact opens as a top-level page so private delivery does not depend on third-party iframe cookies.

Review mode is a separate, explicit response. Artifact Server serves the same stored version through an isolated review address and adds a small review bridge to HTML responses for that session only. The bridge can identify the route, selected text, and selected page element, then exchange bounded messages with Plannotator. It receives no reusable credential. Normal responses, stored files, fingerprints, manifests, downloads, and optional Git history remain unchanged.

Plannotator stores each workspace comment with the Artifact Server installation ID, project ID, artifact ID, exact version ID, route, and anchor. A comment on version 12 continues to load version 12 after version 13 is published. Artifact Server stores the comment threads made on its own artifact versions in its own records; it stores no Plannotator workspace comment, notification, or review-state record.

A public or otherwise reachable Artifact Server needs no extra network component. A private installation needs a customer-provided route or an optional outbound-only connector limited to the paired Artifact Server service. Connecting Plannotator does not change a firewall or make an artifact public.

The detailed connection, authorization, review, lifecycle, acceptance-test, and work-split specification is in [Plannotator and Artifact Server integration](./plannotator-artifact-server-integration-spec.md).

## MCP and Agent Skills

The detailed MCP wire and authorization contract is in [Artifact Server MCP baseline](./artifact-server-mcp-baseline.md). MCP, the browser, and the HTTP API call the same product and authorization services.

### Official MCP connection paths

| Condition | What the person does |
| --- | --- |
| Local, single user | Install Artifact Server and run `artifactserver connect`. There is no browser sign-in, visible token, copied key, Docker requirement, or startup-log step. |
| Hosted or team server with compatible MCP OAuth | Add or select the server's `/mcp` address, sign in and approve in the browser, then return to the AI client. The client renews authorization automatically until it is revoked or disconnected. |
| Private-network team server with compatible MCP OAuth | Connect to the required company network or VPN, then use the same server-address and browser-sign-in flow. Signing in does not change network access. |
| Self-hosted server without compatible MCP OAuth | An administrator creates a scoped API key in the administration interface or administrator CLI. The developer enters it once through the AI client's secret input. Keys never come from startup logs. |
| CI, scripts, or unattended agents | An administrator creates a scoped service API key and stores it in the deployment's secret manager. No browser is involved. |

`artifactserver connect` registers the local `artifactserver mcp` stdio bridge
through the selected client's normal configuration and verifies it with a real
discovery call. The bridge reaches the existing authenticated loopback `/mcp`
endpoint. Its private local credential remains in a user-only file and is never
shown to the user, stored in client configuration, or passed as a process
argument. `artifactserver disconnect` removes the client registration, and
`artifactserver doctor` diagnoses the local service and connection without
revealing credentials.

Account-required artifact links use normal Artifact Server browser sign-in.
Public artifact links require no sign-in. MCP credentials never become browser
cookies.

`artifact_get` returns the exact full-screen Review URL for the current version.
`artifact_open` returns that Review URL and the raw immutable content URL for the
selected version. Agents prefer the Review URL for human handoff and never label
the raw content URL as Review.

These paths are release requirements. Each advertised client must pass clean
connection, repeat connection, disconnect, stale-state recovery, and hostile
credential tests. Remote OAuth paths must also pass renewal and revoke tests. A
local release cannot ship with manual token copying. API-key issuance must use
an administration surface, never startup output.

The initial tool surface is:

```text
artifact_capabilities
artifact_list
artifact_get
artifact_open
artifact_create_upload
artifact_commit_upload
artifact_set_visibility
artifact_set_tags
artifact_set_review_mode
artifact_version_list
artifact_diff
artifact_restore_version
artifact_delete
```

MCP, the CLI, and HTTP adapt the same application services. Their operations
overlap intentionally; they do not contain separate copies of artifact or
authorization logic. The adapter depends on locality. The CLI can read a file
or directory on the user's computer. A remote MCP server cannot and never
accepts an arbitrary client filesystem path. Server-side download from an
arbitrary URL is not part of the initial release.

Publishing starts from one actual file or one finished directory on the client's
filesystem. MCP does not accept raw HTML, CSS, JavaScript, Markdown, or base64
file contents as arguments. The primary local-file path is
`artifactserver publish <path> --project <project>`. The CLI validates
and hashes the selected files, follows the server-issued upload plan, commits
the result, and hides upload IDs, fingerprints, manifests, retry details, and
size thresholds. Any temporary upload address is short-lived, bound to the
declared upload and file, redacted, and handled inside the CLI. An exact retry
after a lost response is safe.

The CLI keeps named profiles for exact server origins. On a remote server with
browser authorization, `artifactserver auth login <server>` opens sign-in and
stores the renewable credential in the operating-system credential store.
Local mode uses private user-only state without browser login or a visible
secret. A self-hosted server without browser authorization uses an
administrator-issued scoped key stored in the same secure profile boundary. CI
uses a scoped service credential from its secret manager. `artifactserver
connect` remains the command for registering an MCP connection; it is not CLI
login.

Artifact Server ships one portable **`artifact-server`** Agent Skill. Its entrypoint selects one internal reference:

- **Artifact work:** publish, update, open, share, list, compare, comment on, and organize artifacts. It uses the CLI when local files are involved and MCP or the CLI for server-only operations.
- **Server operation:** install, deploy, upgrade, back up, restore, inspect, and repair an Artifact Server installation. This route loads only for an explicit administrator request and uses the target's native Compose, Helm, Alchemy, or Pulumi workflow.

The artifact route resolves its target in this order: an explicit address or link, the server recorded in the artifact reference, current conversation context, project default, then user default. If more than one server remains possible, it asks and never guesses. A non-secret `.artifactserver.json` project file may name an exact server origin, CLI profile, and stable project ID, but never contains a credential. A project display name is resolved through the selected server and is never passed to an ID field.

## Deployment architecture

The portable product is the container or local process, database schema, blob-storage interface, URL and manifest contract, API, MCP tools, migrations, health checks, backup and restore acceptance contract, and conformance tests. Each deployment uses the backup mechanism native to its durable providers. Infrastructure tools are replaceable deployment adapters.

Every deployed process records request counts, handling time, and spans. It writes a configurable sample of normal request logs and always logs server failures and requests that take at least one second. It creates a server request ID, returns it in `X-Request-Id`, and uses it to connect HTTP or MCP work to Effect spans. Operators can export logs, metrics, and traces to any standard OTLP collector with OpenTelemetry environment variables. Telemetry records HTTP method, matched route pattern, status, protocol, deployment mode, and installation identity. It does not record authorization values, cookies, query strings, file contents, raw artifact IDs, or raw unbounded paths.

`/health` answers only whether the process is alive. `/ready` answers whether an external-storage process can use its validated configuration, completed migrations, database, and object storage. A dependency failure changes `/ready` to HTTP 503 but does not make `/health` fail.

| Target | Runtime and records | Blob storage | Official deployment surface |
| --- | --- | --- | --- |
| Laptop | One process running directly on the host and SQLite. A local container is optional. | Local disk | Downloadable package and `artifactserver start` |
| One server, compact | One container and SQLite | One persistent data directory | Compact Docker Compose |
| One server, external storage | One or more stateless containers and Postgres | Object storage through a supported adapter | External-storage Compose |
| Kubernetes | Stateless containers and Postgres | S3, GCS, a tested compatible store, or the preview Azure Blob adapter | Helm chart, including AKS |
| Cloudflare | Workers and D1 | R2 | Pinned Alchemy project |
| AWS | ECS Fargate and RDS PostgreSQL | S3 | Pinned Pulumi project |
| GCP | Cloud Run and Cloud SQL PostgreSQL | Google Cloud Storage | Pinned Pulumi project |

Operators use the deployment tool that owns the target: Compose for one server, Helm for Kubernetes, Alchemy for Cloudflare, and Pulumi for AWS and GCP. Artifact Server does not add an infrastructure wrapper. It supplies complete projects, shared inputs and outputs, product probes, and recovery documentation. Pulumi Cloud is optional; an official Pulumi project can use an existing customer-owned S3 or GCS state backend. Azure users deploy the Helm chart to AKS or another Kubernetes cluster.

The exact cross-cloud input, output, secret, runtime-configuration, and evidence
contract is defined in
[`cloud-deployment-contract.md`](./cloud-deployment-contract.md).

Local use runs directly on the host by default and does not require Docker. The
one-server Compose package has two explicit profiles. Compact Compose runs one
application container with SQLite and one persistent data directory. It does
not claim failover or support multiple application writers. External-storage
Compose uses the same image but connects it to existing Postgres and object
storage through a supported adapter; it can run multiple application processes.
Kubernetes uses that external-storage runtime and never stores artifact data on pod-local
filesystems. The packages do not bundle a production database, object-storage
server, ingress controller, DNS server, or certificate authority.

Local use on the same computer uses loopback and `*.localhost`; it needs no
reverse proxy, DNS setup, wildcard certificate, or Caddy. A one-server
installation opened from other devices needs HTTPS routing for the application
origin and wildcard content origin. Caddy is the reference only when the team
does not already have a conforming reverse proxy. Kubernetes uses its Ingress
or Gateway, and managed-cloud packages use their provider edge.

The executable packaging scope, upgrade rules, recovery procedures, and test
matrix are defined in
[`phase-6-packaging.md`](./phase-6-packaging.md).

The blob interface can accept any provider for which a tested adapter exists.
The first external-storage package supports AWS S3 and Cloudflare R2 through its S3
adapter. Another S3-compatible service is supported only after it passes the
same contract tests. Native Google Cloud Storage is supported by the GCP
package. The native Azure Blob adapter is available as a preview for AKS and
other self-managed deployments; it is not an Azure installer and is not called
supported until a real Azure qualification passes.

## Executable conformance checklist

Every product promise, security rule, exclusion, deployment claim, and unresolved release gate in this specification has a stable ID in [`conformance.yml`](./conformance.yml). Each entry names its owning module, normal acceptance test, hostile or failure test, applicable deployments, dependencies, current status, and recorded evidence.

A requirement is complete only when both tests pass on every applicable deployment and the evidence is recorded. The validator and release-gate commands are documented in [`CONFORMANCE.md`](./CONFORMANCE.md).

## First-release access modes

### Local owner

- One process, SQLite, and local blob storage.
- One installation with one default project, project-scoped artifacts, and no organization or Artifact Store layer.
- Single-file and complete-site publishing.
- Browser-native file handling.
- Immutable versions, canonical manifests, text comparison, restore, and two read settings.
- `artifactserver connect`, the credential-hidden local stdio bridge, HTTP API, modern MCP, and `artifact-server` skill.
- Unique `*.localhost` version origins and the browser security tests.
- Git handoff disabled by default; an independently configured Cloudflare Artifacts provider is optional.
- No automatic committed-blob garbage collection.

### Private team

- One digest-pinned Docker image for compact and external-storage profiles.
- Compact Compose for a one-server install plus External-storage Compose that
  connects to existing Postgres and object storage.
- Browser login through WorkOS AuthKit or any OpenID Connect provider the
  installation already runs, scoped API keys, Postgres and native blob drivers.
  One installation configures one browser-login provider.
- Helm chart for Kubernetes. The chart deploys Artifact Server and connects to
  existing Postgres and object storage; it does not hide durable providers
  inside the application release.
- Private multi-file content bootstrap, backup and restore, upgrades, separate health and readiness checks, structured logs, OTLP export, and the server-operation route of the `artifact-server` skill.
- Conformance tests on one server and multi-replica Kubernetes.

The optional Plannotator connection builds on this release. Public or already reachable servers support browser approval, signed operation requests, and top-level private opening first. The review bridge and private outbound connector have their own security and compatibility gates.

### Optional Cloudflare deployment

- Workers, D1, R2, WorkOS-hosted MCP authorization, public CDN delivery, and an off-by-default Cloudflare Artifacts integration.
- A trusted installation directory maps each request to its installation and storage assignment. The request cannot supply an unverified installation ID.
- Core technical safety: tenant isolation, authorization, audit records, recovery, and bounded uploads.

Quotas, abuse operations, malware and copyright handling, reputation controls,
support tiers, and regulated-enterprise promises are policy for a future
artifactserver.com service operator. They are not core OSS first-release
requirements and must not cause speculative product features.

The hosted service starts with one D1 database only after load and failure tests show it is suitable. The architecture does not claim that adding more D1 bindings is an automatic sharding system. Before a second database is needed, choose and test either a D1 installation directory and binding rollout process or an external Postgres control plane.

### Release 4: direct-cloud installers

- Direct Pulumi projects for AWS and GCP, each implementing the shared cloud deployment contract.
- Native object storage on each cloud.
- Upgrade, rollback, state recovery, backup, restore, private-network, and managed-container tests on each cloud.
- The official Helm chart remains available when customers prefer Kubernetes over a provider-specific container service and is the official Azure path on AKS.

## Release gates

The first release is ready only when both the local-owner and private-team workflows pass their separate gates. Hosted Cloudflare and direct-cloud tests gate their own later deployment releases.

Every applicable release must prove:

- one HTML file and one complete client-side site publish and open;
- root-relative assets and SPA navigation stay inside the exact version origin;
- a service worker from one version cannot control another version or the application;
- account-required HTML and all relative assets require the version-scoped content session;
- an artifact cannot submit an authenticated application mutation;
- unsafe manifest paths, symlinks, hash mismatches, oversized uploads, and stale publishes are rejected;
- retrying the same idempotency key returns the original result;
- an intentional identical publish with a new key creates a new version;
- Git-off comparison works and Git failure does not affect the saved version;
- public-to-private changes stop new origin access and attempt the configured CDN purge;
- backup and restore preserve IDs before a deployment is called team-ready;
- local/team target resolution never guesses between configured servers.
- local MCP setup requires no browser, visible token, copied key, Docker requirement, or startup-log inspection;
- remote MCP with OAuth connects from only the `/mcp` address and completes browser approval, renewal, revoke, and reconnect;
- self-hosted and automation API keys are issued through an administration surface and never exposed in startup or diagnostic logs;
- every advertised Codex, Claude Code, Cursor, and VS Code connection path passes from clean and stale client state.

## Known risks and decisions still required

These items can change implementation cost or hosting viability and must be resolved before their named release:

1. **Private multi-file delivery:** top-level bootstrap tokens and version-scoped content cookies have focused tests. Exact-version Review leases and the complete supported-browser and per-deployment `GATE-001` matrix remain open until their recorded qualification completes.
2. **Wildcard content hosts:** local `*.localhost` behavior and a real Cloudflare wildcard TLS probe have evidence. Equivalent DNS, certificate, proxy, and hostile-host proof remains open for each deployment before support is advertised.
3. **Hosted database growth:** load-test D1 and choose the control-plane and second-shard design before hosted scale requires it.
4. **Cloudflare Artifacts:** complete the live binding, REST, smart-HTTP, token, backfill, disable, deletion, recovery, limits, and cost probes before advertising the off-by-default provider. The core product remains supported without access.
5. **WorkOS MCP authorization:** live browser approval, resource-bound tokens, refresh, revocation, reconnect, CIMD, and DCR pass for Codex and Claude Code. Visual Studio Code and claude.ai are deferred client qualifications, not first-release gates.
6. **Embedded self-hosted OAuth:** ship Better Auth only after its beta MCP path passes the security, compatibility, migration, and recovery matrix.
7. **Direct-cloud installers:** selected live AWS and GCP lifecycle probes have evidence, but the complete signed `GATE-007` and full product-conformance runs do not. Private AWS remains a separate unqualified variant. Azure has no direct target; the Azure Blob adapter remains preview until it passes a real provider test.
8. **Optional hosted-service policy:** if artifactserver.com later offers public hosting, its operator must separately own quotas, abuse response, malware and copyright procedures, reputation, suspension, deletion, and appeals. This policy does not gate the core OSS release.
9. **Capacity claims:** the OSS release need not advertise universal capacity or cost envelopes. Any target-specific claim must be backed by measured evidence; enforced input bounds remain part of core safety.
10. **Recovery promises:** choose support tiers, availability target, backup frequency, restore-time target, and acceptable data-loss window for hosted and self-hosted team deployments.
11. **Optional enterprise policy:** encryption-key ownership, regional placement, audit export, legal hold, and contractual deletion are outside the simple first release and should be specified only if an enterprise offering is proposed.
12. **Custom domains:** decide whether customer-owned content domains are supported and how certificates, cookies, abuse handling, and version origins work.
13. **Plannotator review bridge:** test the isolated review response against hostile artifact JavaScript, strict content policies, multi-page sites, single-page routes, service workers, anchor stability, session expiry, and browsers without third-party cookies. Use a browser extension if the injected bridge cannot pass without exposing a reusable credential.
14. **Existing project binding:** decide how an existing Artifact Server project pairs with a Plannotator project, including name conflicts, existing artifacts, unlinking, rollback, archival, and reconnect behavior. Pairing must not silently move artifacts or change IDs.
15. **Private Plannotator route:** choose the first supported path among customer-provided networking, Cloudflare Tunnel, or a product-owned connector. Define health, upgrades, replicas, egress addresses, and failure behavior before advertising one-click private connection.

## Deliberately not included

- Source-code builds or package installation.
- Backend code, databases, server functions, or server-side rendering for an artifact.
- Custom PDF or office-document viewers.
- Media conversion, adaptive streaming, thumbnails, or transcription.
- ZIP extraction or archive browsing.
- Server-side Markdown or document conversion, MDX execution, or syntax highlighting for standalone source files.
- Image, PDF, audio, video, or archive comparison engines.
- Review status, notifications, and workspace collaboration.
- General-purpose source-code hosting.
- Arbitrary add-ons that run inside Artifact Server.
- Automatic firewall changes or a general-purpose tunnel into the customer's network. An optional connector may expose only the paired Artifact Server service.
- Server-side fetching of arbitrary URLs.
