import { validJsonWrite } from "../auth/request-policy";
import type { UserIdentity } from "../auth/permissions";
import { stopLocatorSchema } from "../downtime-ai/analysis-schema";
import { readBoundedJson } from "../downtime-ai/bounded-json";
import { aggregateDowntime } from "./aggregation";
import { canonicalStop, resolveStop } from "./canonical";
import type { CanonicalShift } from "./canonical";
import type { DecisionErrorCode } from "./contracts";
import { buildSummaries } from "./projections";
import { DecisionError } from "./repository";
import type { openInvestigationRepository } from "./repository";
import { decisionSchema } from "./schema";

const codes: Record<DecisionErrorCode, number> = {
  invalid_request: 400, not_found: 404, invalid_reference: 409, source_changed: 409, revision_conflict: 409,
  explanation_required: 422, clarification_not_allowed: 422, internal_error: 500, unauthorized: 401, forbidden: 403,
};

function json(payload: object, status = 200) {
  return Response.json(payload, { status, headers: { "Cache-Control": "private, no-store" } });
}

function failure(error: DecisionErrorCode) {
  return json({ ok: false, error }, codes[error]);
}

function query(request: Request) {
  const params = new URL(request.url).searchParams;
  const entries = Object.fromEntries(params);
  return params.size === Object.keys(entries).length ? entries : null;
}

export function createInvestigationHandlers(
  loadShifts: () => Promise<readonly CanonicalShift[]>,
  getRepository: () => ReturnType<typeof openInvestigationRepository>,
) {
  const summaryLocator = stopLocatorSchema.omit({ stopId: true });
  return {
    async GET(request: Request) {
      const input = stopLocatorSchema.safeParse(query(request));
      if (!input.success) return failure("invalid_request");
      try {
        const resolved = resolveStop(await loadShifts(), input.data);
        if (!resolved) return failure("not_found");
        const snapshot = getRepository().snapshot(canonicalStop(resolved.shift, resolved.stop));
        return json({ ok: true, snapshot, evidence: { messages: resolved.stop.messages, notes: resolved.stop.notes } });
      } catch {
        return failure("internal_error");
      }
    },
    async POST(request: Request, actor: UserIdentity, expectedOrigin?: string) {
      if (!validJsonWrite(request, expectedOrigin)) return failure("invalid_request");
      const input = decisionSchema.safeParse(await readBoundedJson(request, 16_384).catch(() => null));
      if (!input.success) return failure("invalid_request");
      try {
        const resolved = resolveStop(await loadShifts(), input.data);
        if (!resolved) return failure("not_found");
        const snapshot = getRepository().saveDecision(canonicalStop(resolved.shift, resolved.stop), input.data, actor);
        return json({ ok: true, snapshot });
      } catch (error) {
        return failure(error instanceof DecisionError ? error.code : "internal_error");
      }
    },
    async summary(request: Request) {
      const input = summaryLocator.safeParse(query(request));
      if (!input.success) return failure("invalid_request");
      try {
        const shift = (await loadShifts()).find(({ shift }) => shift.machine_id === input.data.machineId
          && shift.shift_id === input.data.shiftId);
        if (!shift) return failure("not_found");
        const repository = getRepository();
        const summaries = buildSummaries([shift], repository.summaries);
        return json({ ok: true, totals: aggregateDowntime(shift, summaries), summaries });
      } catch {
        return failure("internal_error");
      }
    },
  };
}
