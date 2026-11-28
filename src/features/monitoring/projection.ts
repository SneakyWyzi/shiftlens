import { calculateOeeFactors, ratio } from "../../domain/oee";
import type { MachineState, SourceTime } from "../../domain/types";
import { EVENT_ORDER, replayEventSchema } from "./events";
import type { ReplayEvent, ReplayEventType } from "./events";

type StartEvent = Extract<ReplayEvent, { type: "SHIFT_STARTED" }>;
type Quality = Extract<ReplayEvent, { type: "QUALITY_RECORDED" }>["payload"];

export interface LiveInterval {
  sourceId: string;
  state: MachineState;
  start: SourceTime;
  end: SourceTime | null;
}

export function createLiveProjection(runId: string) {
  const history: ReplayEvent[] = [];
  const keys = new Set<string>();
  const counts: Partial<Record<ReplayEventType, number>> = {};
  const intervals: LiveInterval[] = [];
  const closedMs: Record<MachineState, number> = { RUN: 0, STOP: 0, BREAK: 0, NO_SIGNAL: 0 };
  let initial: StartEvent | null = null;
  let quality: Quality | null = null;
  let produced = 0;
  let active: LiveInterval | null = null;
  let completed = false;

  function receive(raw: unknown) {
    const event = replayEventSchema.parse(raw);
    if (event.runId !== runId || event.eventId !== `${runId}:${event.sequence}`) throw new Error("Invalid replay identity");
    if (event.sequence <= history.length) {
      if (JSON.stringify(history[event.sequence - 1]) === JSON.stringify(event)) return false;
      throw new Error("Conflicting event");
    }
    const last = history.at(-1);
    const time = event.at.epochMs;
    const key = `${event.type}:${event.source.file}:${event.source.id}`;
    if (completed || event.sequence !== history.length + 1 || keys.has(key)
      || (last && (time < last.at.epochMs || (time === last.at.epochMs && EVENT_ORDER[event.type] < EVENT_ORDER[last.type])))
      || (initial && (event.machineId !== initial.machineId || event.shiftId !== initial.shiftId || time > initial.payload.end.epochMs))
      || (!initial && event.type !== "SHIFT_STARTED")) throw new Error("Invalid event sequence");

    switch (event.type) {
      case "SHIFT_STARTED": {
        const { end, breaks, plannedSeconds } = event.payload;
        let cursor = time;
        let breakMs = 0;
        for (const pause of breaks) {
          if (pause.start.epochMs < cursor || pause.end.epochMs > end.epochMs) throw new Error("Invalid planned breaks");
          cursor = pause.end.epochMs;
          breakMs += cursor - pause.start.epochMs;
        }
        if (initial || (end.epochMs - time - breakMs) / 1000 !== plannedSeconds) throw new Error("Invalid shift plan");
        initial = event;
        break;
      }
      case "STATE_STARTED":
        if (active) throw new Error("Overlapping equipment states");
        active = { state: event.payload.state, sourceId: event.source.id, start: event.at, end: null };
        break;
      case "STATE_ENDED":
        if (!active || active.sourceId !== event.source.id || active.state !== event.payload.state
          || active.start.epochMs >= time) throw new Error("Unmatched state ending");
        intervals.push({ ...active, end: event.at });
        closedMs[active.state] += time - active.start.epochMs;
        active = null;
        break;
      case "CYCLE_COMPLETED":
        if (active?.state !== "RUN" || event.source.id !== String(event.payload.number)) throw new Error("Cycle outside RUN");
        produced += event.payload.produced;
        break;
      case "MASTER_NOTE":
        if (event.payload.observationStart.epochMs >= time) throw new Error("Invalid observation interval");
        break;
      case "QUALITY_RECORDED":
        if (quality || time !== initial?.payload.end.epochMs) throw new Error("Unexpected shift quality record");
        quality = event.payload;
        break;
      case "SHIFT_COMPLETED":
        if (active || time !== initial?.payload.end.epochMs) throw new Error("Invalid shift ending");
        completed = true;
        break;
      case "CONTROLLER_MESSAGE":
        break;
    }
    history.push(event);
    keys.add(key);
    counts[event.type] = (counts[event.type] ?? 0) + 1;
    return true;
  }

  function snapshot(virtualMs: number) {
    if (!initial) return null;
    const { machineId, shiftId, at: start, payload: plan } = initial;
    const shiftMs = plan.end.epochMs - start.epochMs;
    const elapsedMs = Math.min(shiftMs, Math.max(0, virtualMs - start.epochMs));
    const elapsedBreakMs = plan.breaks.reduce((sum, pause) => sum
      + Math.max(0, Math.min(virtualMs, pause.end.epochMs) - pause.start.epochMs), 0);
    const durations = { ...closedMs };
    if (active) durations[active.state] += Math.max(0, virtualMs - active.start.epochMs);
    const plannedSeconds = (elapsedMs - elapsedBreakMs) / 1000;
    const runSeconds = durations.RUN / 1000;
    const stopSeconds = durations.STOP / 1000;
    const idealSecondsPerItem = ratio(plan.idealCycleSeconds, plan.cavities);
    const qualityCounts = quality?.scope === "whole_shift" ? quality : null;
    const good = qualityCounts ? qualityCounts.produced - qualityCounts.rejected : null;
    const completeSignal = durations.RUN + durations.STOP + durations.BREAK === elapsedMs && durations.NO_SIGNAL === 0;
    const metrics = {
      ...calculateOeeFactors({
        runSeconds, plannedSeconds, completeSignal, idealSecondsPerItem,
        performanceProduction: produced, qualityCounts,
      }),
      shiftSeconds: elapsedMs / 1000, plannedSeconds, runSeconds, stopSeconds, breakSeconds: elapsedBreakMs / 1000,
      produced, good, rejected: qualityCounts?.rejected ?? null, targetGood: plan.targetGood,
      shortfall: completed && good !== null ? Math.max(0, plan.targetGood - good) : null,
      theoreticalMaximum: idealSecondsPerItem === null ? null : ratio(plan.plannedSeconds, idealSecondsPerItem),
    };
    return {
      machineId, shiftId, start, end: plan.end, product: plan.product,
      progress: elapsedMs / shiftMs, machineState: active?.state ?? null, virtualMs, metrics,
      timeline: active ? [...intervals, active] : intervals.slice(),
      counts: { ...counts }, producedMatchesQuality: qualityCounts ? qualityCounts.produced === produced : null,
    };
  }

  return { receive, snapshot, eventsAfter: (sequence: number) => history.slice(sequence), get sequence() { return history.length; } };
}

export type Projection = NonNullable<ReturnType<ReturnType<typeof createLiveProjection>["snapshot"]>>;
