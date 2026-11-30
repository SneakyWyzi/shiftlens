import type { StopLocator } from "../downtime-ai/contracts";
import { canonicalStop } from "./canonical";
import type { CanonicalShift, CanonicalStop } from "./canonical";
import type { SummaryIndex } from "./contracts";

export function buildSummaries(
  shifts: readonly CanonicalShift[],
  getSummaries: (stops: readonly CanonicalStop[]) => SummaryIndex,
  locator?: Omit<StopLocator, "stopId">,
): SummaryIndex {
  const requested: CanonicalStop[] = [];
  for (const { shift, stops } of shifts) {
    if (locator && (shift.machine_id !== locator.machineId || shift.shift_id !== locator.shiftId)) continue;
    for (const stop of stops) {
      requested.push(canonicalStop(shift, stop));
    }
  }
  return getSummaries(requested);
}
