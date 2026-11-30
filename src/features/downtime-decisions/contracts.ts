import type { StopEvidence } from "@/domain/investigation";
import type { StopAnalysis } from "../downtime-ai/analysis-schema";
import type { DowntimeCategory, StopLocator } from "../downtime-ai/contracts";
import type { Role } from "../auth/permissions";

export const STATUS_LABELS = {
  unreviewed: "Не разобрано",
  needs_clarification: "Требуется уточнение",
  ai_recommended: "Рекомендация ИИ",
  confirmed: "Подтверждено мастером",
  corrected: "Скорректировано мастером",
  stale: "Решение устарело",
} as const;

export type InvestigationStatus = keyof typeof STATUS_LABELS;

export interface StoredAnalysis {
  id: string;
  model: string;
  createdAt: string;
  analysis: StopAnalysis;
}

export interface DecisionFields {
  category: DowntimeCategory;
  analysisId: string | null;
  explanation: string;
  clarificationAnswer: string;
}

export interface Decision extends DecisionFields {
  fingerprint: string;
  revision: number;
  clarificationQuestion: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEvent extends Omit<Decision, "updatedAt"> {
  id: string;
  type: "confirmed" | "revised";
  previousCategory: DowntimeCategory | null;
  actorId: string;
  actorLabel: string;
  actorRole: Role | null;
}

export interface StopSummary {
  fingerprint: string;
  status: InvestigationStatus;
  category: DowntimeCategory | null;
  suggestedCategory: DowntimeCategory | null;
  analysisStatus?: StopAnalysis["status"];
  decisionAnalysisStatus?: StopAnalysis["status"];
}

export interface StopSnapshot {
  fingerprint: string;
  decision: Decision | null;
  latestAnalysis: StoredAnalysis | null;
  analyses: StoredAnalysis[];
  history: AuditEvent[];
  summary: StopSummary;
}

export interface DecisionInput extends StopLocator, DecisionFields {
  fingerprint: string;
  expectedRevision: number;
}

export type DecisionErrorCode = "invalid_request" | "not_found" | "invalid_reference" | "source_changed"
  | "revision_conflict" | "explanation_required" | "clarification_not_allowed" | "internal_error" | "unauthorized" | "forbidden";

export type InvestigationResponse = { ok: true; snapshot: StopSnapshot } | { ok: false; error: DecisionErrorCode };
export type InvestigationEvidence = Pick<StopEvidence, "messages" | "notes">;
export type InvestigationReadResponse = (Extract<InvestigationResponse, { ok: true }> & { evidence: InvestigationEvidence })
  | Extract<InvestigationResponse, { ok: false }>;
export type SummaryIndex = Record<string, StopSummary>;

export const ISSUE_LABELS = {
  pending: "Без решения",
  conflicting: "Противоречия без решения",
  insufficient: "Недостаток сведений без решения",
  resolvedConflict: "Противоречия с решением мастера",
  resolvedInsufficient: "Недостаток сведений с решением мастера",
} as const;

export type InvestigationIssue = keyof typeof ISSUE_LABELS;

export function matchesIssue(summary: StopSummary | undefined, issue: InvestigationIssue) {
  if (issue === "pending") return !summary?.category;
  if (issue === "resolvedConflict") return Boolean(summary?.category) && summary?.decisionAnalysisStatus === "conflicting";
  if (issue === "resolvedInsufficient") return Boolean(summary?.category) && summary?.decisionAnalysisStatus === "insufficient";
  return !summary?.category && summary?.analysisStatus === issue;
}

export function stopKey({ machineId, shiftId, stopId }: StopLocator) {
  return JSON.stringify([machineId, shiftId, stopId]);
}

export function locateStop(shift: { machine_id: string; shift_id: string }, stopId: string): StopLocator {
  return { machineId: shift.machine_id, shiftId: shift.shift_id, stopId };
}

export function classifyStatus(fingerprint: string, decision: Pick<Decision, "category" | "revision"> | null, latest: StopAnalysis | null, stale: boolean): StopSummary {
  const status = decision ? (decision.revision > 1 ? "corrected" : "confirmed")
    : stale ? "stale" : latest ? (latest.status === "consistent" ? "ai_recommended" : "needs_clarification") : "unreviewed";
  return { fingerprint, status, category: decision?.category ?? null, suggestedCategory: latest?.category ?? null,
    ...(latest && { analysisStatus: latest.status }) };
}

export function explanationRequired(category: DowntimeCategory, decision: Decision | null, analysis: StopAnalysis | null) {
  return Boolean((decision && decision.category !== category)
    || (analysis && (analysis.status !== "consistent" || analysis.category !== category)));
}

export function meaningfulExplanation(explanation: string) {
  return explanation.trim().length >= 8 && (explanation.match(/\p{L}/gu)?.length ?? 0) >= 3;
}
