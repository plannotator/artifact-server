# 0035: Artifact owner and opt-in restricted access

**Status:** Accepted
**Date:** December 13, 2026

Amends AUTH-002, AUTH-008, and SCP-008, and the statement in the product
specification that the installation is the only trust boundary for reading.
Recorded as VIS-001 through VIS-006. Nothing changes for an artifact unless
someone chooses the new setting.

Proposed by a contributor in pull request 88 for an installation of about 300
people, and accepted with the changes recorded under "What changed in review".

## Decision

Every artifact records its **owner**: the principal that created it. A third
access setting, **restricted**, joins `account_required` and `public_link`.
`account_required` stays the default, and both existing settings behave
exactly as before.

| Who | `restricted` | `account_required` (default) | `public_link` |
| --- | --- | --- | --- |
| Owner, through the browser, MCP OAuth, or their own member-bound key, while an active member | sees and manages it | unchanged | unchanged |
| Installation administrator acting directly (browser session, MCP OAuth or OIDC bearer) | sees and manages it | unchanged | unchanged |
| Other members, and an administrator's own API key | it does not exist for them | unchanged | unchanged |
| Service principals and the installation token, whatever their capabilities | it does not exist for them | unchanged | unchanged |
| Anonymous readers | sign-in required, exactly as for `account_required` | unchanged | unchanged |
| Derived copies outside the server (Git history mirror) | never receive it | unchanged | unchanged |

Only the owner or an administrator may switch an artifact to or from
`restricted`. Only an administrator may change an artifact's owner.

## Why

A private-team installation publishes many pages that are not meant for
everyone yet: personal drafts, notes for a later review, pages that will be
shared once they are finished. Before this decision every admitted member
could find, read, overwrite, restore, and delete each of them.

`f1586f7` removed per-artifact ownership to keep the access model small, and
this decision does not undo that simplification. The removed ownership never
restricted reading and only gated mutation. Restricted access is a new,
opt-in reading rule for one artifact at a time.

## Recorded decisions

### One gate in the application layer, default deny

The rule is written once, in `src/core/artifact-visibility.ts`, and applied in
one place, `ArtifactVisibilityService` in `src/application/artifact-visibility.ts`.
Application services do not receive raw artifact reads: the composition root
hands those reads only to the gate. Every artifact read asks the gate with the
requesting principal and gets either a `VisibleArtifact` or the same
`ArtifactNotFound` an unknown id produces. Reads keyed by an artifact (saved
versions, comment threads, the action history, linked-source bindings, and
idempotent replays) take a `VisibleArtifact`, so they cannot be reached
without passing the gate first. Listings, search, sort-by-comments, and
dispatch creation take the gate's listing scope, which storage applies inside
the query so pagination stays correct.

A read path added later therefore cannot show a restricted artifact without
someone deliberately writing a new raw read port. The surfaces that go through
the gate today:

- HTTP: listing, search and tag filters, artifact metadata, the version list,
  one version, the version file, media, and archive (export) routes,
  comparisons, the action history, review-mode changes, comments and threads,
  content sessions, the `/artifacts/<id>` and `/review/<id>` public links,
  Review preview leases, linked-source capture, relink, and live sessions,
  Git history clone credentials, and dispatch creation.
- MCP: every artifact, version, diff, comment, Git history, and linked-source
  tool, and the dispatch mailbox, which assembles bundles through the same
  services as the agent's principal.
- The web interface and the CLI, which use the HTTP API. Review's Markdown
  preview (decision 0036) reads each file through the version file route or a
  Review lease, and its link relay only selects another file of the same
  version, which is read the same way. The diagram renderer it loads is a
  static application asset that carries no artifact data.

The Kanban board in the local workspace specification is not implemented yet.
When it is, its cards must read artifacts through the same gate.

### Hidden answers exactly like unknown

A member or service principal that may not see a restricted artifact gets the
same status and body as for an id that never existed, on every route and tool,
including mutations and the Git history clone endpoint. Dispatching one of its
threads answers like an unknown thread. An idempotent replay of an earlier
publication returns the artifact only while the caller may still see it.

Anonymous requests to `/artifacts/<id>` answer "sign in" for a restricted
artifact exactly as for an `account_required` one. Artifact ids are random,
and an anonymous reader learns nothing about who may see the artifact.

### Issued sessions are re-checked on every read

Content sessions, Review preview leases, and live sessions outlive the request
that issued them. Every byte read of a restricted artifact therefore re-checks
the session holder against the member directory: the owner while an active
member, or an active administrator. A session held by anyone else stops
serving, even if its row survives a race with the switch to restricted, and
the owner's own sessions stop when the owner is deactivated. Switching to
restricted also deletes other principals' sessions and unconsumed bootstraps
in the same transaction, as the contributor's version did.

### Linked and embedded artifacts

Another artifact can point at a restricted artifact's content URL, for
example in an iframe, but the content host serves those bytes only to a
session issued for that exact version, and a member cannot obtain one for a
restricted artifact. A Review lease serves only the version it was issued
for. Linked-source artifacts (local files bound to an artifact) read their
binding, capture, relink, and live view through the gate like any other
artifact.

### Public links are an explicit owner choice

`restricted` and `public_link` are exclusive values of one field, so a
restricted artifact never has a working public link. To share a restricted
artifact publicly, its owner or an administrator switches it to
`public_link`, which also makes it visible to every member. Switching back to
`restricted` blocks new public requests at once; copies already downloaded
cannot be recalled. This keeps one rule a reader can predict: a public link
works exactly when the artifact is visible to everyone.

### The Git history mirror never receives a restricted artifact

The mirror copies files to an external Git provider, outside every check in
this decision. A restricted artifact queues no mirror job, is left out of the
backfill when history is enabled, and is left out of the project estimate.
Restricting an artifact that was already mirrored retires its queued jobs and
queues deletion of its provider repository; a job already in flight finds the
artifact ineligible when it completes and deletes the repository too. The
claim step retires any mirror job of a restricted artifact that a retry put
back in the queue.

History already pushed is deleted from the provider, but clones that people
made before the switch cannot be recalled, and provider-issued clone
credentials may stay valid until they expire (at most one hour). A repository
deleted this way is not recreated if the artifact is later shared again; its
saved versions in Artifact Server remain the record.

### Owners who leave

Deactivating an owner changes nothing on its own: the artifact stays
restricted and stays hidden from members, so a person leaving never exposes
their drafts. The deactivated owner's credentials and open content sessions
stop working. Administrators still see the artifact and can change its access,
delete it, or hand it to another active member with
`PUT /api/v1/artifacts/<id>/owner` or from the owner row in Review's Details
panel. The handover is recorded as a
`change_access` action, because the owner decides who can see a restricted
artifact, and on a restricted artifact it ends the previous owner's content
sessions in the same transaction. Only an active member can receive an
artifact; service principals, inactive members, and unknown ids are refused.
If the former owner is reactivated later, they see the artifact only if they
still own it.

### Administrators see everything; their keys do not

An administrator acting directly sees every artifact, so a page that must come
down can always be found. An administrator's member-bound API key is a
delegated credential, like every other API key, and does not carry the
administrator's view: administration in this product already requires a
direct human principal.

### Service principals never see restricted artifacts

A service key with `artifact:read` or `artifact:manage:any` acts for an
automation, not a person. It does not see restricted artifacts, and only a
person can publish a new artifact as restricted, because a service principal
would own something it could never see. In local-owner mode there is one
person, so MCP does not advertise the setting there.

### Storage: two additive columns

Each backend gains a nullable `owner_principal_id` and a `restricted` flag on
`artifacts`, plus an index for the owner-scoped listing; `idempotency_records`
gains `restricted` for replays. `access_setting` and its CHECK constraint stay
as they are, and the repositories map the pair to one API value. Adding a third
CHECK value would need a rebuild of `artifacts` on SQLite and D1. Migrations:
SQLite schema 15, D1 revision 12, Postgres `0014_artifact_owner`. On D1 the
owner migration runs after the review-mode migration, which rebuilds
`idempotency_records` and carries over a `restricted` column that a database
upgraded from the contributor's revision 10 already holds. Existing
artifacts take the publisher of their version 1 as owner.

## What changed in review

The contributor's version added the check one route and one service at a
time, pushed restricted artifacts to the Git history mirror, re-checked
nothing after a session was issued, left linked-source reads unchecked, and
had no way to hand over an artifact whose owner left. The maintainers moved
the rule into the single gate above, kept restricted artifacts out of the
mirror, added the per-read holder check and the administrator handover, and
added hostile tests that try every read path as another member.

## Requirements

- **VIS-001:** every artifact records its owner; new artifacts record the
  creating principal and existing ones are backfilled from version 1.
- **VIS-002:** a restricted artifact is visible to only its owner and
  administrators on every read path, and every other caller gets the answer
  an unknown artifact gets.
- **VIS-003:** issued content sessions, Review leases, and live sessions are
  re-checked on every read; embedding and linked-source paths do not reach a
  restricted artifact.
- **VIS-004:** the Git history mirror never receives a restricted artifact,
  and restricting a mirrored artifact deletes its pushed history.
- **VIS-005:** deactivating an owner exposes nothing, and only an
  administrator hands an artifact to another active member.
- **VIS-006:** Review offers the restricted setting only to those the server
  lets restrict, shows the owner, and gives administrators the handover.

## What it amends

- **AUTH-002:** `account_required` stays the default and still admits every
  member, unless the artifact is restricted.
- **AUTH-008:** every admitted human member can manage artifacts they can see.
- **SCP-008:** there is still no per-project or per-artifact member list. The
  one documented reader rule is owner plus administrators, which SCP-008-F
  already allows by refusing only an undocumented reader ACL.
- **Product specification** `#sharing`, `#scope`, and `#decisions`: three
  access settings, and the installation is no longer the only read boundary.

## Not part of this decision

- Grants to named members or groups. They would extend `restricted` with a
  grant list later, under their own decision.
- A handover initiated by the owner, and automatic handover on deactivation.
- An installation-wide setting that hides `account_required` or makes
  `restricted` the default.

## Rejected alternatives

### Checks at each route

The contributor's first version. Every new route or tool would have shown
restricted artifacts until someone remembered to add the check.

### A restricted artifact with a working public link

It would let a page be public to the internet while hidden from colleagues,
which nobody would predict, and every public-link inventory and audit would
need a second rule.

### Hand restricted artifacts to the deactivating administrator automatically

It moves private drafts to a person who did not ask for them, and the move is
easy to miss. An explicit handover is visible in the action history.

### An installation-wide "private by default" mode

Every artifact would start private, and every share would need a second step.
It changes the experience of every installation that is happy with the
default.

### Restore the removed ownership as it was

It gated mutation only, never reading, so it does not answer the problem.

### Per-project member lists

Moves the problem from one page to a whole project and adds a membership
surface per project, which SCP-008 and PRJ-003 rule out.
