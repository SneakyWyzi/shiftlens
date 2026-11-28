import { validJsonWrite } from "../auth/request-policy";
import { canonicalStop, resolveStop } from "../downtime-decisions/canonical";
import type { CanonicalShift, CanonicalStop } from "../downtime-decisions/canonical";
import type { StopSnapshot } from "../downtime-decisions/contracts";
import type { StopAnalysis } from "./analysis-schema";
import { stopLocatorSchema } from "./analysis-schema";
import { readBoundedJson } from "./bounded-json";
import type { AnalysisErrorCode, AnalyzeStopResponse } from "./contracts";
import { analyzeStop } from "./investigate-stop";
import { AnalysisError } from "./provider";
import type { AnalysisProvider } from "./provider";

const ERROR_STATUS: Record<AnalysisErrorCode, number> = {
  invalid_request: 400, not_found: 404, busy: 429, model_unavailable: 503,
  timeout: 504, invalid_result: 502, evidence_too_large: 413, internal_error: 500,
  unauthorized: 401, forbidden: 403, rate_limited: 429,
};

function json(payload: AnalyzeStopResponse | { available: boolean }, status = 200, retryAfter = 2) {
  return Response.json(payload, {
    status,
    headers: { "Cache-Control": "private, no-store", ...(status === 429 ? { "Retry-After": String(retryAfter) } : {}) },
  });
}

function failure(error: AnalysisErrorCode, retryAfter?: number) {
  return json({ ok: false, error }, ERROR_STATUS[error], retryAfter);
}

export function createStopAnalysisHandlers(
  provider: AnalysisProvider,
  loadShifts: () => Promise<readonly CanonicalShift[]>,
  persist?: (stop: CanonicalStop, analysis: StopAnalysis) => StopSnapshot,
) {
  let active = false;
  let nextStart = 0;
  let accountWindowEnd = 0;
  const requestsPerAccount = new Map<string, number>();
  let healthCheck: Promise<boolean> | undefined;
  let lastHealth: { available: boolean; expires: number } | undefined;

  return {
    async GET() {
      if (lastHealth && lastHealth.expires > Date.now()) return json({ available: lastHealth.available });
      healthCheck ??= provider.isAvailable()
        .catch(() => false)
        .then((available) => {
          lastHealth = { available, expires: Date.now() + 1_500 };
          return available;
        })
        .finally(() => { healthCheck = undefined; });
      return json({ available: await healthCheck });
    },
    async POST(request: Request, actorId?: string, expectedOrigin?: string) {
      if (!validJsonWrite(request, expectedOrigin)) return failure("invalid_request");

      const input = stopLocatorSchema.safeParse(await readBoundedJson(request, 4096).catch(() => null));
      if (!input.success) return failure("invalid_request");
      const now = Date.now();
      if (active || now < nextStart) return failure("busy");
      if (actorId) {
        if (now >= accountWindowEnd) {
          requestsPerAccount.clear();
          accountWindowEnd = now + 300_000;
        }
        const count = requestsPerAccount.get(actorId) ?? 0;
        if (count >= 12) return failure("rate_limited", Math.ceil((accountWindowEnd - now) / 1000));
        requestsPerAccount.set(actorId, count + 1);
      }

      active = true;
      nextStart = now + 1_500;
      try {
        const resolved = resolveStop(await loadShifts(), input.data);
        if (!resolved) return failure("not_found");
        const analysis = await analyzeStop(provider, resolved.shift, resolved.stop, request.signal);
        const snapshot = persist?.(canonicalStop(resolved.shift, resolved.stop), analysis);
        return json({ ok: true, analysis, ...(snapshot && { snapshot }) });
      } catch (error) {
        if (error instanceof AnalysisError) {
          if (error.code === "model_unavailable") lastHealth = undefined;
          return failure(error.code);
        }
        return failure("internal_error");
      } finally {
        active = false;
      }
    },
  };
}
