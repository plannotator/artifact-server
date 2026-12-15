# Plannotator HTML viewer

The web build pins `@plannotator/ui` to 0.31.0. Its bundled composer accepts
a synchronous callback and paints a comment before the server has confirmed
it. Review needs to retain drafts per member, recover failed posts, and keep
the editor outside untrusted HTML.

The pnpm patch exposes selection changes, cancel, add/remove target, flash,
and scroll through the existing viewer bridge. It also places markers in
the margin and groups collisions. When a target has no reliable anchor, the
viewer includes a position in the draft message only. The shell hashes it
to distinguish, for example, two shapes in one drawing. A position never
becomes a stored pin or a selector for replay.

The shell validates messages and supplies the artifact, version, file and
author. Only stored comments return to the viewer. Do not add credentials,
comment drafts or application controls to the published page.

On a viewer upgrade, compare the upstream controlled composer and marker
APIs first. Remove the patch and the corresponding build inputs when the
upstream component supports both. Otherwise rebase the patch with `pnpm patch`
and `pnpm patch-commit`, check the local type declarations, and rerun the
browser tests for selections, annotation mode, Markdown, fragments, draft
isolation and the Review workspace. Verify both a frozen install and
`pnpm test:local-package`. The server package uses the already built web
bundle and never installs the web workspace.
