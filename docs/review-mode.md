# Review mode

HTML artifacts have two Review modes. **Annotate** captures clicks for comments. **Interact** lets clicks reach the artifact so people can use a prototype. The existing mode toggle and Escape shortcut remain available.

Every artifact has a default `reviewMode`: `annotate` or `interact`. Existing artifacts and new artifacts without an explicit choice default to `annotate`. The default belongs to the artifact and remains through publication and restore of immutable versions.

## Review a file

Open a Review link to work on the version and file the sender selected. In full screen, open **Comments** to see the discussion. On a phone, **More** also gives you access to files and downloads. Use **Exit full screen** to return to the workspace.

- In **Annotate**, select text or a page element. Check the excerpt, add another target if needed and select **Post comment**. A numbered marker opens its thread. Use **Add a comment** in **Comments** for a note about the version as a whole.
- Use **Cancel** on an unfinished reply to keep a local draft. Select **Resume reply** on that thread to continue. **Discard** removes the draft.
- In **Files**, choose the file you want to preview. You can download that file or download the version as a ZIP when it contains several files.
- In **History**, select **Versions** to compare two versions or **Activity** to see what happened. Opening an older version leaves the current release alone. **Make current** requires confirmation.
- Drag a panel divider to change its width. Shift-click it to restore the default. With the divider focused, use the left and right arrows to resize it or **Shift+Enter** to reset it. A plain click or **Enter** closes the panel.

Open **Keyboard shortcuts** in the catalog footer to see the available keys or turn off single-key shortcuts. When those shortcuts are enabled, **?** opens the same list.

## Share a review

Open **Share** and check the version and file under **Review version**. For an interactive example, choose **Interact** under **Open in**. Select **Copy Review link** to include that choice in the link. It has no effect on the saved default.

| Destination | What the recipient opens |
| --- | --- |
| Review version | The selected version, file and discussion, subject to the recipient's access. |
| Latest release | The current release without Review. This address follows later releases and works while the release is public. |
| Raw version | The selected version's entry file without Review. For a private version, first open the raw artifact from Review to authorize the browser. |

**Manage access** changes who can open the artifact. Even while viewing an older version, the public link serves the current release. Check its version before saving. If the version or the audience changed, review the refreshed details and choose again.

## Choose a default when publishing

With the CLI:

```sh
artifactserver publish ./dist --name "Product prototype" --review-mode interact
```

`--review-mode` applies only to a new artifact. It cannot be combined with `--artifact` when publishing a new version.

With MCP, include `reviewMode` in the `new_artifact` target of `artifact_commit_upload`:

```json
{
  "kind": "new_artifact",
  "name": "Product prototype",
  "reviewMode": "interact"
}
```

The HTTP upload-commit request accepts the same field in `target`. A `new_version` target does not accept it.

## Change an existing default

Read the artifact to obtain its current version ID. Call `artifact_set_review_mode` with `artifactId`, `reviewMode`, `expectedCurrentVersionId`, a new `idempotencyKey`, and, when needed, `projectId`.

The HTTP equivalent is:

```http
PATCH /api/v1/artifacts/art_example/review-mode?projectId=prj_example
Idempotency-Key: example-review-mode-change
Content-Type: application/json

{"reviewMode":"interact","expectedCurrentVersionId":"ver_example"}
```

The project query is optional. The operation requires artifact-management permission and checks that the current version still matches `expectedCurrentVersionId`. Reuse the idempotency key only for an exact retry. Changing the default records a `change_review_mode` action; it creates no version and changes no stored file bytes or version IDs.

## Override a mode in a link

Add `mode=interact` or `mode=annotate` to a Review URL. For example, add `&mode=interact` to the returned `links.review` URL, which already has query parameters.

The initial mode is chosen in this order: a valid link override, the artifact's stored default, then `annotate`. An invalid mode value is ignored. Review navigation preserves a valid override, and browser back and forward restore it. Changing the mode with the toggle or Escape does not change the stored default. Refreshing Review data or changing the selected version does not reset a manual choice.

Mode selection changes HTML Review interaction only. It does not change artifact access, sandboxing, raw-content links, or the presentation of image and video previews.
