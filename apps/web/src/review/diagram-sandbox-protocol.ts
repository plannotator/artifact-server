import {z} from "zod";

export const diagramTextLimit = 20_000;
export const diagramResultLimit = 2_000_000;
/** All diagrams in one document share this rendering budget. */
export const diagramDocumentBudgetMilliseconds = 20_000;
/** The error name a job reports when the document budget is spent. */
export const diagramBudgetErrorName = "DiagramBudgetExceeded";

/** One diagram render job sent by Review into the opaque diagram frame. */
export const diagramRequestSchema = z.object({
  id: z.string().min(1).max(120).regex(/^[a-z0-9-]+$/u),
  text: z.string().max(diagramTextLimit),
  theme: z.enum(["light", "dark"]),
}).strict();

export type DiagramRequest = z.infer<typeof diagramRequestSchema>;

/** Every reply the diagram frame may send back to Review. */
export const diagramReplySchema = z.discriminatedUnion("type", [
  z.object({type: z.literal("ready")}).strict(),
  z.object({id: z.string(), svg: z.string().max(diagramResultLimit), type: z.literal("result")}).strict(),
  z.object({id: z.string(), type: z.literal("error")}).strict(),
]);

export type DiagramReply = z.infer<typeof diagramReplySchema>;
