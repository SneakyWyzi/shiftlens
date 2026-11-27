import type {
  Interval, MachineMessage, MachineState, ShiftDataset, SourceTime, SupervisorNote,
} from "./types";

export interface TimelineSegment extends Interval {
  readonly state: MachineState;
  readonly recordId: string | null;
  readonly durationSeconds: number;
}

export interface StopEvidence extends TimelineSegment {
  readonly state: "STOP";
  readonly recordId: string;
  readonly messages: readonly MachineMessage[];
  readonly notes: readonly SupervisorNote[];
}

function durationMs({ start, end }: Interval): number {
  return end.epochMs - start.epochMs;
}

export function buildTimeline({ shift, states }: ShiftDataset): TimelineSegment[] {
  const segments: TimelineSegment[] = [];
  function addGap(start: SourceTime, end: SourceTime) {
    if (start.epochMs >= end.epochMs) return;
    segments.push({ start, end, state: "NO_SIGNAL", recordId: null, durationSeconds: (end.epochMs - start.epochMs) / 1000 });
  }

  let cursor = shift.start;
  for (const record of states) {
    addGap(cursor, record.start);
    segments.push({
      start: record.start,
      end: record.end,
      state: record.state,
      recordId: record.record_id,
      durationSeconds: durationMs(record) / 1000,
    });
    cursor = record.end;
  }
  addGap(cursor, shift.end);
  return segments;
}

function matchStopEvidence(timeline: readonly TimelineSegment[], { messages, notes }: ShiftDataset): StopEvidence[] {
  const stops: StopEvidence[] = [];
  for (const segment of timeline) {
    if (segment.state !== "STOP" || segment.recordId === null) continue;
    const { start, end } = segment;
    stops.push({
      ...segment,
      state: "STOP",
      recordId: segment.recordId,
      messages: messages.filter(({ time }) => start.epochMs <= time.epochMs && time.epochMs < end.epochMs),
      notes: notes.filter((note) => note.start.epochMs < end.epochMs && start.epochMs < note.end.epochMs),
    });
  }
  return stops;
}

function ratio(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  const result = numerator / denominator;
  return Number.isFinite(result) ? result : null;
}

function calculateMetrics({ shift, plannedBreaks, quality }: ShiftDataset, timeline: readonly TimelineSegment[]) {
  const byStateMs: Record<MachineState, number> = { RUN: 0, STOP: 0, BREAK: 0, NO_SIGNAL: 0 };
  for (const segment of timeline) byStateMs[segment.state] += durationMs(segment);

  const shiftMs = durationMs(shift);
  const runSeconds = byStateMs.RUN / 1000;
  const stopSeconds = byStateMs.STOP / 1000;
  const plannedSeconds = shift.planned_seconds;
  const secondsPerItem = shift.ideal_cycle_s / shift.active_cavities;
  const idealSecondsPerItem = Number.isFinite(secondsPerItem) && secondsPerItem > 0 ? secondsPerItem : null;
  const { produced, rejected, scope: qualityScope } = quality;
  const good = produced - rejected;
  const completeSignal = byStateMs.NO_SIGNAL === 0;
  const wholeShiftCounts = qualityScope === "whole_shift";

  const availability = completeSignal ? ratio(runSeconds, plannedSeconds) : null;
  const performance = completeSignal && wholeShiftCounts && idealSecondsPerItem !== null
    ? ratio(produced * idealSecondsPerItem, runSeconds)
    : null;
  const qualityRate = ratio(good, produced);
  const oee = availability !== null && performance !== null && qualityRate !== null
    ? availability * performance * qualityRate
    : null;

  return {
    shiftSeconds: shiftMs / 1000,
    breakSeconds: plannedBreaks.reduce((sum, interval) => sum + durationMs(interval), 0) / 1000,
    plannedSeconds,
    runSeconds,
    stopSeconds,
    noSignalSeconds: byStateMs.NO_SIGNAL / 1000,
    shiftSignalCoverage: (shiftMs - byStateMs.NO_SIGNAL) / shiftMs,
    plannedSignalCoverage: ((byStateMs.RUN + byStateMs.STOP) / 1000) / plannedSeconds,
    idealCycleSeconds: shift.ideal_cycle_s,
    activeCavities: shift.active_cavities,
    idealSecondsPerItem,
    theoreticalMaximum: idealSecondsPerItem === null ? null : ratio(plannedSeconds, idealSecondsPerItem),
    targetGood: shift.target_good,
    produced,
    rejected,
    good,
    shortfall: wholeShiftCounts ? Math.max(0, shift.target_good - good) : null,
    qualityScope,
    availability,
    performance,
    quality: qualityRate,
    oee,
  };
}

export function investigateShift(dataset: ShiftDataset) {
  const timeline = buildTimeline(dataset);
  return {
    timeline,
    stops: matchStopEvidence(timeline, dataset),
    metrics: calculateMetrics(dataset, timeline),
  };
}
