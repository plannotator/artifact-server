import { z } from "zod";

import type {
  HtmlAnnotationTarget,
  HtmlElementAnchor,
} from "@plannotator/ui/components/html-viewer";

/** Protocol version carried by every host <-> review-frame message. */
export const reviewProtocolVersion = 1;

const versionSchema = z.literal(reviewProtocolVersion);

const anchorPointSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

/**
 * Trust-boundary caps mirror @plannotator/ui's own parent-side validation
 * (useHtmlAnnotation.ts:120-140) so a stored anchor can never be larger than
 * one the viewer would have produced.
 */
const htmlElementAnchorSchema = z.object({
  point: anchorPointSchema.optional(),
  selector: z.string().min(1).max(1_024),
  tagName: z.string().min(1).max(64),
  text: z.string().max(400).optional(),
});

const htmlAnnotationTargetSchema = z.object({
  anchor: htmlElementAnchorSchema.optional(),
  label: z.string().max(64).optional(),
  text: z.string().max(10_000),
});

/**
 * The anchor shape this client stores on a comment thread. The server treats
 * it as opaque, so the frame is its only reader: anything it does not
 * recognise (a whole-file `{kind: "page"}` anchor, an anchor written by a
 * future client) becomes `null` and the thread simply gets no page marker,
 * which is the same fail-closed outcome the bridge's own anchor builder uses.
 */
export const reviewAnchorSchema = z.object({
  htmlAdditionalTargets: z.array(htmlAnnotationTargetSchema).max(16).optional(),
  htmlAnchor: htmlElementAnchorSchema.nullable(),
  originalText: z.string().max(10_000),
});

const optionalAnchorSchema = reviewAnchorSchema.nullable().catch(null);

/** One comment thread as the host projects it into the page. */
export const reviewAnnotationSchema = z.object({
  anchor: optionalAnchorSchema,
  body: z.string(),
  state: z.enum(["open", "resolved"]),
  threadId: z.string().min(1),
});

const themeTokensSchema = z.record(
  z.string().regex(/^--[a-z0-9-]+$/iu),
  z.string().max(256),
);

const targetKeySchema = z.string().min(1).max(64);

/** A page can suggest targets. The trusted shell alone supplies the file,
 * version, author and body and decides when to submit a comment. */
const selectionSchema = z.object({
  anchor: reviewAnchorSchema,
  // Only a hint for the private draft digest. A position is never an anchor.
  draftPositions: z.array(z.string().min(1).max(1_024).nullable()).max(17).optional(),
  keys: z.array(targetKeySchema).max(17),
  label: z.string().max(64).optional(),
  serial: z.number().int().positive(),
}).strict().refine(({anchor, draftPositions, keys}) => {
  const extra = anchor.htmlAdditionalTargets?.length ?? 0;
  return (keys.length === extra + 1 || (keys.length === 0 && extra === 0))
    && (draftPositions === undefined || draftPositions.length === keys.length)
    && new Set(keys).size === keys.length
    && (anchor.htmlAnchor !== null || anchor.originalText.trim() !== "");
});

export type ReviewSelection = z.infer<typeof selectionSchema>;

/** Every message the host is allowed to send into the review frame. */
export const hostMessageSchema = z.discriminatedUnion("type", [
  z.object({
    action: z.enum(["clear", "flash", "remove", "pick", "stop"]),
    key: targetKeySchema.optional(),
    serial: z.number().int().positive(),
    type: z.literal("as-review-edit-selection"),
    v: versionSchema,
  }).strict(),
  z.object({
    annotateModeActive: z.boolean().optional(),
    annotations: z.array(reviewAnnotationSchema),
    baseHref: z.string().nullable(),
    entryPath: z.string(),
    html: z.string(),
    isLight: z.boolean(),
    /** A generated Markdown document whose link clicks the frame relays. */
    linkRelay: z.boolean().optional(),
    readOnly: z.boolean(),
    themeTokens: themeTokensSchema,
    type: z.literal("as-review-init"),
    v: versionSchema,
  }),
  z.object({
    annotations: z.array(reviewAnnotationSchema),
    type: z.literal("as-review-annotations"),
    v: versionSchema,
  }),
  z.object({
    isLight: z.boolean(),
    themeTokens: themeTokensSchema,
    type: z.literal("as-review-theme"),
    v: versionSchema,
  }),
  z.object({
    active: z.boolean(),
    type: z.literal("as-review-annotate-mode"),
    v: versionSchema,
  }),
  z.object({
    threadId: z.string().nullable(),
    type: z.literal("as-review-focus"),
    v: versionSchema,
  }),
]);

export type HostMessage = z.infer<typeof hostMessageSchema>;
export type ReviewAnnotation = z.infer<typeof reviewAnnotationSchema>;
export type ReviewAnchor = z.infer<typeof reviewAnchorSchema>;
export type ReviewInit = Extract<HostMessage, {type: "as-review-init"}>;
export type ReviewTheme = Extract<HostMessage, {type: "as-review-theme"}>;

/**
 * A link click inside a generated Markdown document: an ordinary web or mail
 * address to open in a new tab, or another file in the same version.
 */
export const reviewLinkSchema = z.discriminatedUnion("kind", [
  z.object({
    href: z.string().max(4096).refine(isOpenableUrl),
    kind: z.literal("external"),
  }).strict(),
  z.object({
    kind: z.literal("path"),
    path: z.string().min(1).max(1024),
  }).strict(),
]);

export type ReviewLink = z.infer<typeof reviewLinkSchema>;

/** Only absolute http, https, and mailto addresses may leave the sandbox. */
export function isOpenableUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:";
  } catch {
    return false;
  }
}

export const downloadHrefSchema = z.string().min(1).max(4096);

/** Every message the review frame sends back to the host. */
export const frameMessageSchema = z.discriminatedUnion("type", [
  z.object({
    href: downloadHrefSchema,
    type: z.literal("as-review-download"),
    v: versionSchema,
  }).strict(),
  z.object({
    type: z.literal("as-review-ready"),
    v: versionSchema,
  }),
  z.object({
    selection: selectionSchema.nullable(),
    type: z.literal("as-review-selection"),
    v: versionSchema,
  }).strict(),
  z.object({
    threadId: z.string().nullable(),
    type: z.literal("as-review-select"),
    v: versionSchema,
  }),
  z.object({
    active: z.boolean(),
    type: z.literal("as-review-annotate-mode-request"),
    v: versionSchema,
  }),
  z.object({
    threadIds: z.array(z.string()),
    type: z.literal("as-review-unanchored"),
    v: versionSchema,
  }),
  z.object({
    link: reviewLinkSchema,
    type: z.literal("as-review-open-link"),
    v: versionSchema,
  }),
]);

export type FrameMessage = z.infer<typeof frameMessageSchema>;

/** Build the anchor stored on a thread from what the viewer emitted. */
export function reviewAnchorFrom(
  originalText: string,
  htmlAnchor: HtmlElementAnchor | undefined,
  htmlAdditionalTargets: HtmlAnnotationTarget[] | undefined,
): ReviewAnchor {
  const anchor: ReviewAnchor = {
    htmlAnchor: htmlAnchor ?? null,
    originalText,
  };
  if (htmlAdditionalTargets !== undefined && htmlAdditionalTargets.length > 0) {
    return {...anchor, htmlAdditionalTargets};
  }
  return anchor;
}
