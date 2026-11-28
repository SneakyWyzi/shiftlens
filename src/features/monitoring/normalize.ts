import type { ShiftDataset } from "../../domain/types";
import { EVENT_ORDER, MAX_REPLAY_EVENTS } from "./events";
import type { ReplayEvent } from "./events";

type SourceEvent<T = ReplayEvent> = T extends ReplayEvent ? Omit<T, "runId" | "eventId" | "sequence" | "machineId" | "shiftId"> : never;

export function normalizeReplay(dataset: ShiftDataset, runId: string): ReplayEvent[] {
  const { shift, plannedBreaks, states, cycles, messages, notes, quality } = dataset;
  const machineId = shift.machine_id;
  const shiftId = shift.shift_id;
  const shiftSource = { file: "shifts.csv", id: shiftId } as const;
  const drafts: SourceEvent[] = [
    {
      type: "SHIFT_STARTED", at: shift.start, source: shiftSource,
      payload: {
        end: shift.end, plannedSeconds: shift.planned_seconds, idealCycleSeconds: shift.ideal_cycle_s,
        cavities: shift.active_cavities, targetGood: shift.target_good, product: shift.product,
        breaks: plannedBreaks.map(({ start, end }) => ({ start, end })),
      },
    },
    { type: "SHIFT_COMPLETED", at: shift.end, source: shiftSource, payload: {} },
    // quality.csv has no publication timestamp. Release the aggregate at shift close.
    {
      type: "QUALITY_RECORDED", at: shift.end, source: { file: "quality.csv", id: shiftId },
      payload: { scope: quality.scope, produced: quality.produced, rejected: quality.rejected },
    },
  ];
  for (const record of states) {
    const source = { file: "states.csv", id: record.record_id } as const;
    const payload = { state: record.state };
    drafts.push(
      { type: "STATE_STARTED", at: record.start, source, payload },
      { type: "STATE_ENDED", at: record.end, source, payload },
    );
  }
  for (const cycle of cycles) {
    drafts.push({
      type: "CYCLE_COMPLETED", at: cycle.end, source: { file: "cycles.csv", id: String(cycle.cycle_no) },
      payload: { number: cycle.cycle_no, durationSeconds: cycle.duration_s, produced: cycle.produced },
    });
  }
  for (const message of messages) {
    drafts.push({
      type: "CONTROLLER_MESSAGE", at: message.time, source: { file: "messages.csv", id: message.record_id },
      payload: { text: message.message },
    });
  }
  for (const note of notes) {
    drafts.push({
      type: "MASTER_NOTE", at: note.end, source: { file: "notes.csv", id: note.record_id },
      payload: { observationStart: note.start, text: note.comment },
    });
  }
  if (drafts.length > MAX_REPLAY_EVENTS) throw new Error("Replay exceeds available journal capacity");
  drafts.sort((a, b) => a.at.epochMs - b.at.epochMs || EVENT_ORDER[a.type] - EVENT_ORDER[b.type]
    || (a.type === "CYCLE_COMPLETED" && b.type === "CYCLE_COMPLETED" ? a.payload.number - b.payload.number
      : a.source.id < b.source.id ? -1 : Number(a.source.id > b.source.id)));
  return drafts.map((event, index) => ({
    ...event, runId, machineId, shiftId, sequence: index + 1, eventId: `${runId}:${index + 1}`,
  }));
}
