import { z } from "zod";
import { stopLocatorSchema } from "../downtime-ai/analysis-schema";

export const EXPLANATION_LIMIT = 1000;
export const CLARIFICATION_LIMIT = 1200;

export const decisionSchema = stopLocatorSchema.extend({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1),
  category: z.enum(["breakdown", "changeover", "material_wait", "other"]),
  analysisId: z.uuid().nullable(),
  explanation: z.string().max(EXPLANATION_LIMIT).trim(),
  clarificationAnswer: z.string().max(CLARIFICATION_LIMIT).trim(),
});
