# Review on desktop and mobile

These screenshots show the same local sample in Chromium at matching viewport sizes. The reference is `e57b2a6`. Both builds use the same two saved versions, files and conversations. The sample data is fictional. Local ports differ between builds.

| Interaction | Window | Before | After | What to check |
| --- | --- | --- | --- | --- |
| Open a direct Review link | 320 × 640 | [Before](before-small.png) | [After](after-small.png) | The controls fit across the bottom and Exit stays visible. |
| Read an annotated page | 390 × 844 | [Before](before-phone-comments.png) | [After](after-phone-comments.png) | The two open notes and a reply fit. A general note has no missing target warning. |
| Select a pin with both panels open | 1280 × 800 | [Before](before-laptop.png) | [After](after-laptop.png) | The frame grows from 554 to 668 CSS pixels. The pin and its matching quote share a number. |
| Write about a paragraph | 1440 × 900 | [Before](before-selection.png) | [After](after-selection.png) | The draft sits in Comments and the highlighted paragraph remains readable. |
| Compare version 1 to version 2 | 1440 × 900 | [Before](before-compare.png) | [After](after-compare.png) | The viewed version, comparison direction and links to changed files stay together. |
| Review a public link removal | 390 × 844 | [Before](before-links-confirm.png) | [After](after-links-confirm.png) | Check the name, project and version of each release before confirming. |

These images document appearance. Run `pnpm test:web` for behavior, including draft recovery, navigation, stale access changes and retry handling. Run `pnpm verify:iteration` for the full local verification path. Neither command represents a physical device or assistive technology session.
