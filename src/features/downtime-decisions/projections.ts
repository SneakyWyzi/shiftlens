import type { StopLocator } from "../downtime-ai/contracts";
import { canonicalStop } from "./canonical";
import type { CanonicalShift, CanonicalStop } from "./canonical";
import { stopKey } from "./contracts";
import type { StopSummary, SummaryIndex } from "./contracts";

export function buildSummaries(
  shifts: readonly CanonicalShift[],
  getSummary: (stop: CanonicalStop) => StopSummary,
  locator?: Omit<StopLocator, "stopId">,
): SummaryIndex {
  const summaries: SummaryIndex = {};
  for (const { shift, stops } of shifts) {
    if (locator && (shift.machine_id !== locator.machineId || shift.shift_id !== locator.shiftId)) continue;
    for (const stop of stops) {
      const canonical = canonicalStop(shift, stop);
      summaries[stopKey(canonical.locator)] = getSummary(canonical);
    }
  }
  return summaries;
}
