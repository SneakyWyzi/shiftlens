import { can } from "../auth/permissions";
import type { Role } from "../auth/permissions";
import type { SummaryIndex } from "../downtime-decisions/contracts";
import type { ShiftInvestigation } from "../shift-workspace/presentation";
import { selectAnalyticsShifts } from "./filters";
import type { AnalyticsFilters } from "./filters";

export async function loadAnalyticsFor(role: Role, filters: AnalyticsFilters, sources: {
  shifts: () => Promise<ShiftInvestigation[]>;
  summaries: (shifts: readonly ShiftInvestigation[]) => SummaryIndex;
}) {
  if (!can(role, "viewAnalytics")) return null;
  const all = await sources.shifts();
  const { shifts, selected } = selectAnalyticsShifts(all, filters);
  return { all, shifts, selected, summaries: sources.summaries(shifts) };
}
