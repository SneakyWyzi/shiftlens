import { z } from "zod";
import { CATEGORY_LABELS } from "./contracts";

export const stopLocatorSchema = z.strictObject({
  machineId: identifier(),
  shiftId: identifier(),
  stopId: identifier(),
});

function identifier() {
  return z.string().min(1).max(192).refine((id) => id.trim().length > 0 && !/[\u0000-\u001f\u007f]/u.test(id));
}

const category = z.enum(Object.keys(CATEGORY_LABELS) as [keyof typeof CATEGORY_LABELS, ...(keyof typeof CATEGORY_LABELS)[]]);
const question = z.string().min(1).max(240);
const commonFields = {
  explanation: z.string().min(1).max(500),
  evidenceReferences: z.array(z.strictObject({
    source: z.enum(["controller", "master"]),
    recordId: z.string().min(1).max(192),
    explanation: z.string().min(1).max(200),
  })).max(16),
  discrepancies: z.array(z.string().min(1).max(240)).max(4),
};

const insufficient = z.strictObject({
  status: z.literal("insufficient"), category: z.null(), ...commonFields, clarificationQuestion: question,
});
export const stopAnalysisSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("consistent"), category, ...commonFields, clarificationQuestion: z.null() }),
  z.strictObject({
    status: z.literal("conflicting"), category: z.null(), ...commonFields,
    discrepancies: commonFields.discrepancies.min(1), clarificationQuestion: question,
  }),
  insufficient,
  z.strictObject({
    status: z.literal("needs_clarification"), category: z.null(), ...commonFields, clarificationQuestion: question,
  }),
]);

export type StopAnalysis = z.infer<typeof stopAnalysisSchema>;
export const stopAnalysisJsonSchema = z.toJSONSchema(stopAnalysisSchema, { target: "draft-7" });
export const insufficientAnalysisJsonSchema = z.toJSONSchema(insufficient, { target: "draft-7" });
