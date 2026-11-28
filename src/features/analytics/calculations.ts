import { ratio } from "../../domain/oee";
import { CATEGORY_LABELS } from "../downtime-ai/contracts";
import type { DowntimeCategory } from "../downtime-ai/contracts";
import { aggregateDowntime } from "../downtime-decisions/aggregation";
import { locateStop, stopKey } from "../downtime-decisions/contracts";
import type { SummaryIndex } from "../downtime-decisions/contracts";
import type { ShiftInvestigation, ShiftMetrics } from "../shift-workspace/presentation";

export function wholeShift(metrics: ShiftMetrics) {
  return metrics.noSignalSeconds === 0 && metrics.qualityScope === "whole_shift";
}

export function dataLimitations(metrics: ShiftMetrics) {
  return [
    ...(metrics.noSignalSeconds > 0 ? ["Есть интервалы без сигнала"] : []),
    ...(metrics.qualityScope !== "whole_shift" ? ["Контроль качества охватывает только учтённые циклы"] : []),
  ];
}

export function productionLoss(metrics: ShiftMetrics) {
  if (!wholeShift(metrics) || metrics.idealSecondsPerItem === null || metrics.idealSecondsPerItem <= 0
    || !Number.isFinite(metrics.idealSecondsPerItem) || metrics.plannedSeconds <= 0 || metrics.runSeconds < 0) return null;
  const theoretical = metrics.plannedSeconds / metrics.idealSecondsPerItem;
  const running = metrics.runSeconds / metrics.idealSecondsPerItem;
  if (![theoretical, running, metrics.produced, metrics.good].every(Number.isFinite)) return null;
  const availability = theoretical - running;
  const performance = running - metrics.produced;
  const quality = metrics.produced - metrics.good;
  const totalLoss = theoretical - metrics.good;
  const components = [
    { key: "availability", label: "Потери от простоев", amount: availability },
    { key: "performance", label: "Потери скорости", amount: performance },
    { key: "quality", label: "Брак", amount: quality },
  ] as const;
  const positiveBalance = totalLoss > 0 && components.every(({ amount }) => amount >= 0);
  const largest = components.filter(({ amount }) => amount > 0).sort((a, b) => b.amount - a.amount);
  const drivers = largest.filter(({ amount }) => amount === largest[0]?.amount).map(({ key }) => key);
  return {
    theoretical, running, availability, performance, quality, totalLoss, drivers,
    balance: theoretical - availability - performance - quality,
    good: metrics.good, target: metrics.targetGood, produced: metrics.produced,
    targetDifference: metrics.good - metrics.targetGood, fulfillment: ratio(metrics.good, metrics.targetGood),
    components: components.map((part) => ({ ...part, share: positiveBalance ? part.amount / totalLoss : null })),
    unusual: components.some(({ amount }) => amount < 0),
  };
}

export function planTotals(shifts: readonly ShiftInvestigation[]) {
  let good = 0;
  let target = 0;
  let eligible = 0;
  for (const { metrics } of shifts) {
    if (!wholeShift(metrics)) continue;
    good += metrics.good;
    target += metrics.targetGood;
    eligible++;
  }
  return { good, target, eligible, excluded: shifts.length - eligible, fulfillment: ratio(good, target) };
}

export function compareShifts(shifts: readonly ShiftInvestigation[]) {
  return shifts.map(({ shift, metrics }) => ({
    shift,
    oee: wholeShift(metrics) ? metrics.oee : null,
    availability: metrics.noSignalSeconds === 0 ? metrics.availability : null,
    performance: wholeShift(metrics) ? metrics.performance : null,
    quality: metrics.quality,
    qualityScope: metrics.qualityScope,
    plan: wholeShift(metrics) ? {
      good: metrics.good, target: metrics.targetGood, fulfillment: ratio(metrics.good, metrics.targetGood),
      difference: metrics.good - metrics.targetGood,
    } : null,
    limitations: dataLimitations(metrics),
  }));
}

export function compareMachines(shifts: readonly ShiftInvestigation[]) {
  const machines = new Map<string, ShiftInvestigation[]>();
  for (const entry of shifts) {
    const key = entry.shift.machine_id;
    const group = machines.get(key) ?? [];
    group.push(entry);
    machines.set(key, group);
  }
  return [...machines.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([machine, entries]) => {
    const totals = entries.reduce((sum, { metrics }) => ({
      run: sum.run + metrics.runSeconds, stop: sum.stop + metrics.stopSeconds,
      planned: sum.planned + metrics.plannedSeconds, produced: sum.produced + metrics.produced,
    }), { run: 0, stop: 0, planned: 0, produced: 0 });
    return { machine, shifts: entries.length, ...totals, plan: planTotals(entries), coverage: ratio(totals.run + totals.stop, totals.planned) };
  });
}

export function downtimePareto(shifts: readonly ShiftInvestigation[], summaries: SummaryIndex) {
  const categories = Object.keys(CATEGORY_LABELS) as DowntimeCategory[];
  const totals = { breakdown: 0, changeover: 0, material_wait: 0, other: 0 };
  let knownMs = 0;
  let unclassifiedMs = 0;
  for (const shift of shifts) {
    const downtime = aggregateDowntime(shift, summaries);
    knownMs += Math.round(downtime.registered * 1000);
    unclassifiedMs += Math.round(downtime.unclassified * 1000);
    for (const category of categories) totals[category] += Math.round(downtime.categories[category] * 1000);
  }
  const confirmedMs = knownMs - unclassifiedMs;
  let runningMs = 0;
  const rows = categories.filter((category) => totals[category] > 0)
    .sort((a, b) => totals[b] - totals[a]).map((category) => {
      runningMs += totals[category];
      return { category, seconds: totals[category] / 1000, cumulative: runningMs / confirmedMs };
    });
  return { known: knownMs / 1000, confirmed: confirmedMs / 1000, unclassified: unclassifiedMs / 1000,
    coverage: ratio(confirmedMs, knownMs), rows };
}

export function investigationCounts(shifts: readonly ShiftInvestigation[], summaries: SummaryIndex) {
  const result = { total: 0, confirmed: 0, pending: 0, conflicting: 0, insufficient: 0, resolvedConflict: 0, resolvedInsufficient: 0 };
  for (const { shift, stops } of shifts) {
    for (const stop of stops) {
      if (stop.state !== "STOP") continue;
      const summary = summaries[stopKey(locateStop(shift, stop.recordId))];
      result.total++;
      if (summary?.category) {
        result.confirmed++;
        if (summary.decisionAnalysisStatus === "conflicting") result.resolvedConflict++;
        if (summary.decisionAnalysisStatus === "insufficient") result.resolvedInsufficient++;
      } else {
        result.pending++;
        if (summary?.analysisStatus === "conflicting") result.conflicting++;
        if (summary?.analysisStatus === "insufficient") result.insufficient++;
      }
    }
  }
  return result;
}
