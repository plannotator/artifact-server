# 0037: Review mode is an artifact default with a link override

**Status:** Accepted
**Date:** December 13, 2026

Recorded as ART-012 and PRV-006. The contract is in the
[artifact Review mode spec](../artifact-review-mode-spec.md).

## Decision

Each artifact stores a default HTML Review mode, `annotate` or `interact`.
Existing artifacts and artifacts created without a choice use `annotate`. A
Review link can override the default for one visit with `mode=annotate` or
`mode=interact`. The mode button and Escape still switch modes, and a manual
switch never changes the stored default.

The initial mode is chosen in this order:

1. An exact `mode=annotate` or `mode=interact` query value.
2. The artifact's stored default.
3. `annotate`.

## Why

HTML prototypes open in Annotate mode, so their controls do not respond until
the reader switches modes. The author knows whether an artifact is a document
to comment on or a prototype to use, so the author sets the default. A person
who shares a link can pick the mode for that link.

We did not adopt the alternative of remembering each reader's last mode in
browser storage. A remembered mode would apply to every artifact the reader
opens, including documents that need Annotate mode, and would make the same
link open differently for different people.

## Recorded decisions

### The default belongs to the artifact, not a version

The mode is artifact metadata, like tags and access. It survives new
versions and restores, and changing it creates no version and changes no
stored bytes or version IDs. A change uses the normal artifact-management
permission, an expected current-version ID, and an idempotency key, and it
records a `change_review_mode` action.

### The link value is untrusted input

The browser accepts only the two exact values and ignores anything else. The
mode decides only whether clicks reach the preview or start a comment. It
does not change authentication, access settings, the preview sandbox, or
raw-content links. Interact mode gives a reader nothing they could not get by
pressing Escape.

### Retries keep their original answer

Idempotency records keep the review mode that the original request returned,
so an exact retry returns the same artifact state even after the default
changes. Publication digests include the mode only when it is `interact`, so
retries recorded before this change still match.

### Storage

SQLite, Postgres, and Cloudflare D1 each add a `review_mode` column to
artifacts and idempotency records, with `annotate` for existing rows, and
accept the `change_review_mode` action. The schema revisions are SQLite 14,
Postgres migration 13, and D1 11.
