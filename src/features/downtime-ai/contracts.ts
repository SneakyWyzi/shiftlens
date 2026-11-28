import type { StopAnalysis } from "./analysis-schema";

export const CATEGORY_LABELS = {
  breakdown: "Поломка",
  changeover: "Переналадка",
  material_wait: "Ожидание сырья",
  other: "Иное",
} as const;

export type DowntimeCategory = keyof typeof CATEGORY_LABELS;

export interface StopLocator {
  readonly machineId: string;
  readonly shiftId: string;
  readonly stopId: string;
}

export type AnalysisErrorCode =
  | "invalid_request" | "not_found" | "busy" | "model_unavailable"
  | "timeout" | "invalid_result" | "evidence_too_large" | "internal_error";

export type AnalyzeStopResponse =
  | { ok: true; analysis: StopAnalysis }
  | { ok: false; error: AnalysisErrorCode };
