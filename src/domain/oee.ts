export function ratio(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(denominator) || denominator <= 0) return null;
  const value = numerator / denominator;
  return Number.isFinite(value) ? value : null;
}

export function calculateOeeFactors(input: {
  runSeconds: number;
  plannedSeconds: number;
  completeSignal: boolean;
  idealSecondsPerItem: number | null;
  performanceProduction: number | null;
  qualityCounts: { produced: number; rejected: number } | null;
}) {
  const { runSeconds, plannedSeconds, completeSignal, idealSecondsPerItem, performanceProduction, qualityCounts } = input;
  const availability = completeSignal ? ratio(runSeconds, plannedSeconds) : null;
  const performance = completeSignal && performanceProduction !== null && idealSecondsPerItem !== null
    ? ratio(performanceProduction * idealSecondsPerItem, runSeconds) : null;
  const quality = qualityCounts ? ratio(qualityCounts.produced - qualityCounts.rejected, qualityCounts.produced) : null;
  const oee = availability !== null && performance !== null && quality !== null ? availability * performance * quality : null;
  return { availability, performance, quality, oee };
}
