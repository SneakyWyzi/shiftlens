import { randomUUID } from "node:crypto";
import { openDatabase } from "../../lib/database";
import type { UserIdentity } from "../auth/permissions";
import { stopAnalysisSchema } from "../downtime-ai/analysis-schema";
import type { StopAnalysis } from "../downtime-ai/analysis-schema";
import type { DowntimeCategory } from "../downtime-ai/contracts";
import type { CanonicalStop } from "./canonical";
import { classifyStatus, explanationRequired, meaningfulExplanation, stopKey } from "./contracts";
import type { AuditEvent, Decision, DecisionErrorCode, DecisionFields, DecisionInput, StoredAnalysis, SummaryIndex } from "./contracts";
import { inTransaction } from "./migrations";
import { decisionSchema } from "./schema";
import { SUMMARY_BATCH_SQL } from "./summary-query";

type SqlRow = Record<string, unknown>;
const identity = "machine_id = ? AND shift_id = ? AND stop_id = ?";
const version = `${identity} AND fingerprint = ?`;

export class DecisionError extends Error {
  constructor(readonly code: DecisionErrorCode) {
    super(code);
  }
}

function identifiers({ locator }: CanonicalStop) {
  return [locator.machineId, locator.shiftId, locator.stopId] as const;
}

function analysisFromRow(row: SqlRow): StoredAnalysis {
  return {
    id: String(row.id),
    model: String(row.model),
    createdAt: String(row.created_at),
    analysis: stopAnalysisSchema.parse(JSON.parse(String(row.response))),
  };
}

function readDecisionFields(row: SqlRow): Omit<Decision, "updatedAt"> {
  return {
    category: row.category as DowntimeCategory,
    analysisId: row.analysis_id as string | null,
    explanation: String(row.explanation),
    clarificationQuestion: row.clarification_question as string | null,
    clarificationAnswer: String(row.clarification_answer),
    fingerprint: String(row.fingerprint),
    revision: Number(row.revision),
    createdAt: String(row.created_at),
  };
}

function sameDecision(current: Decision, fields: DecisionFields) {
  return current.category === fields.category && current.analysisId === fields.analysisId
    && current.explanation === fields.explanation && current.clarificationAnswer === fields.clarificationAnswer;
}

export function openInvestigationRepository(path: string) {
  const database = openDatabase(path);

  const statements = {
    latest: database.prepare(`SELECT * FROM ai_analyses WHERE ${version} ORDER BY rowid DESC LIMIT 1`),
    byAnalysisId: database.prepare(`SELECT * FROM ai_analyses WHERE ${version} AND id = ?`),
    analyses: database.prepare(`SELECT * FROM ai_analyses WHERE ${identity} ORDER BY rowid DESC`),
    decision: database.prepare(`SELECT * FROM decisions WHERE ${version}`),
    hasStale: database.prepare(`SELECT 1 FROM decisions WHERE ${identity} AND fingerprint <> ? LIMIT 1`),
    events: database.prepare(`SELECT * FROM decision_events WHERE ${identity} ORDER BY rowid DESC`),
    summaries: database.prepare(SUMMARY_BATCH_SQL),
    addAnalysis: database.prepare(`
      INSERT INTO ai_analyses (id, machine_id, shift_id, stop_id, fingerprint, model, response, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),
    saveDecision: database.prepare(`
      INSERT INTO decisions (machine_id, shift_id, stop_id, fingerprint, category, analysis_id, explanation,
        clarification_question, clarification_answer, revision, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (machine_id, shift_id, stop_id, fingerprint) DO UPDATE SET
        category = excluded.category, analysis_id = excluded.analysis_id, explanation = excluded.explanation,
        clarification_question = excluded.clarification_question, clarification_answer = excluded.clarification_answer,
        revision = excluded.revision, updated_at = excluded.updated_at
    `),
    addEvent: database.prepare(`
      INSERT INTO decision_events (id, machine_id, shift_id, stop_id, fingerprint, event_type, previous_category,
        category, analysis_id, explanation, clarification_question, clarification_answer, actor_id, actor_label, revision, created_at, actor_role)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
  };

  function getDecision(stop: CanonicalStop): Decision | null {
    const row = statements.decision.get(...identifiers(stop), stop.fingerprint);
    return row ? { ...readDecisionFields(row), updatedAt: String(row.updated_at) } : null;
  }

  function getLatest(stop: CanonicalStop) {
    const row = statements.latest.get(...identifiers(stop), stop.fingerprint);
    return row ? analysisFromRow(row) : null;
  }

  function state(stop: CanonicalStop) {
    const decision = getDecision(stop);
    const latestAnalysis = getLatest(stop);
    const stale = !decision && Boolean(statements.hasStale.get(...identifiers(stop), stop.fingerprint));
    return { decision, latestAnalysis, stale };
  }

  function summarize(stop: CanonicalStop, { decision, latestAnalysis, stale } = state(stop)) {
    const summary = classifyStatus(stop.fingerprint, decision, latestAnalysis?.analysis ?? null, stale);
    if (decision?.analysisId) {
      if (decision.analysisId === latestAnalysis?.id) {
        summary.decisionAnalysisStatus = latestAnalysis.analysis.status;
      } else {
        const row = statements.byAnalysisId.get(...identifiers(stop), stop.fingerprint, decision.analysisId);
        if (row) summary.decisionAnalysisStatus = analysisFromRow(row).analysis.status;
      }
    }
    return summary;
  }

  function summaries(stops: readonly CanonicalStop[]): SummaryIndex {
    const result: SummaryIndex = {};
    const batchSize = 512;
    const multiple = stops.length > batchSize;
    if (multiple) database.exec("BEGIN");
    try {
      for (let offset = 0; offset < stops.length; offset += batchSize) {
        const requested = stops.slice(offset, offset + batchSize).map((stop) => [...identifiers(stop), stop.fingerprint]);
        for (const row of statements.summaries.all(JSON.stringify(requested))) {
          const decision = row.category == null ? null : { category: row.category as DowntimeCategory, revision: Number(row.revision) };
          const latest = row.latest_response == null ? null : stopAnalysisSchema.parse(JSON.parse(String(row.latest_response)));
          const summary = classifyStatus(String(row.fingerprint), decision, latest, Boolean(row.stale));
          if (row.linked_response != null) {
            summary.decisionAnalysisStatus = row.same_analysis
              ? latest?.status : stopAnalysisSchema.parse(JSON.parse(String(row.linked_response))).status;
          }
          result[stopKey({ machineId: String(row.machine_id), shiftId: String(row.shift_id), stopId: String(row.stop_id) })] = summary;
        }
      }
      if (multiple) database.exec("COMMIT");
      return result;
    } catch (error) {
      if (multiple) database.exec("ROLLBACK");
      throw error;
    }
  }

  function snapshot(stop: CanonicalStop) {
    const history: AuditEvent[] = statements.events.all(...identifiers(stop)).map((row) => ({
      ...readDecisionFields(row),
      id: String(row.id),
      type: row.event_type as AuditEvent["type"],
      previousCategory: row.previous_category as DowntimeCategory | null,
      actorId: String(row.actor_id),
      actorLabel: String(row.actor_label),
      actorRole: row.actor_role as AuditEvent["actorRole"],
    }));
    const resolution = state(stop);
    return {
      fingerprint: stop.fingerprint,
      decision: resolution.decision,
      latestAnalysis: resolution.latestAnalysis,
      summary: summarize(stop, resolution),
      history,
      analyses: statements.analyses.all(...identifiers(stop)).map(analysisFromRow),
    };
  }

  function saveDecision(stop: CanonicalStop, input: DecisionInput, actor: UserIdentity) {
    if (actor.role !== "master") throw new DecisionError("forbidden");
    const parsed = decisionSchema.safeParse(input);
    if (!parsed.success) throw new DecisionError("invalid_request");
    const fields = parsed.data;
    if (fields.fingerprint !== stop.fingerprint) throw new DecisionError("source_changed");

    return inTransaction(database, () => {
      const current = getDecision(stop);
      const currentRevision = current?.revision ?? 0;
      if (current && sameDecision(current, fields)
        && (fields.expectedRevision === currentRevision || fields.expectedRevision === currentRevision - 1)) return snapshot(stop);
      if (fields.expectedRevision !== currentRevision) throw new DecisionError("revision_conflict");

      const latest = getLatest(stop);
      if (fields.analysisId !== (latest?.id ?? null)) throw new DecisionError("invalid_reference");
      const question = latest?.analysis.clarificationQuestion ?? null;
      if (fields.clarificationAnswer && question === null) throw new DecisionError("clarification_not_allowed");
      if (explanationRequired(fields.category, current, latest?.analysis ?? null)
        && (!meaningfulExplanation(fields.explanation)
          || (current && current.category !== fields.category && current.explanation === fields.explanation))) {
        throw new DecisionError("explanation_required");
      }

      const now = new Date().toISOString();
      const revision = currentRevision + 1;
      const key = [...identifiers(stop), stop.fingerprint] as const;
      const decision = [fields.category, fields.analysisId, fields.explanation, question, fields.clarificationAnswer] as const;
      statements.saveDecision.run(...key, ...decision, revision, current?.createdAt ?? now, now);
      statements.addEvent.run(randomUUID(), ...key, current ? "revised" : "confirmed", current?.category ?? null,
        ...decision, actor.id, actor.displayName, revision, now, actor.role);
      return snapshot(stop);
    });
  }

  return {
    close: () => database.close(),
    summary: summarize,
    summaries,
    snapshot,
    saveDecision,
    storeAnalysis(stop: CanonicalStop, model: string, result: StopAnalysis) {
      const analysis = stopAnalysisSchema.parse(result);
      statements.addAnalysis.run(randomUUID(), ...identifiers(stop), stop.fingerprint, model,
        JSON.stringify(analysis), new Date().toISOString());
    },
  };
}
