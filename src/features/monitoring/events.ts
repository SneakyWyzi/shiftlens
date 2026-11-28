import { z } from "zod";
import { MACHINE_STATES, QUALITY_SCOPES } from "../../domain/types";

export const MAX_REPLAY_EVENTS = 4096;
const id = z.string().min(1).max(192);
const at = z.strictObject({
  source: z.iso.datetime({ offset: true }),
  epochMs: z.int().nonnegative(),
}).refine(({ source, epochMs }) => Date.parse(source) === epochMs && source.endsWith("+05:00"));
const interval = z.strictObject({ start: at, end: at }).refine(({ start, end }) => start.epochMs < end.epochMs);
const amount = z.int().nonnegative();
const base = {
  runId: z.uuid(), eventId: id, sequence: z.int().min(1).max(MAX_REPLAY_EVENTS),
  machineId: id, shiftId: id, at,
};
const state = z.strictObject({ state: z.enum(MACHINE_STATES) });
const reference = <T extends string>(file: T) => z.strictObject({ file: z.literal(file), id });
export const replayEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...base, type: z.literal("SHIFT_STARTED"), source: reference("shifts.csv"),
    payload: z.strictObject({
      end: at, plannedSeconds: z.number().positive(), idealCycleSeconds: z.number().positive(),
      cavities: z.int().positive(), targetGood: amount, product: id, breaks: z.array(interval).max(64),
    }),
  }),
  z.strictObject({ ...base, type: z.literal("STATE_STARTED"), source: reference("states.csv"), payload: state }),
  z.strictObject({ ...base, type: z.literal("STATE_ENDED"), source: reference("states.csv"), payload: state }),
  z.strictObject({
    ...base, type: z.literal("CYCLE_COMPLETED"), source: reference("cycles.csv"),
    payload: z.strictObject({ number: z.int().positive(), durationSeconds: z.number().positive(), produced: amount }),
  }),
  z.strictObject({
    ...base, type: z.literal("CONTROLLER_MESSAGE"), source: reference("messages.csv"),
    payload: z.strictObject({ text: z.string().min(1).max(4096) }),
  }),
  z.strictObject({
    ...base, type: z.literal("MASTER_NOTE"), source: reference("notes.csv"),
    payload: z.strictObject({ observationStart: at, text: z.string().min(1).max(4096) }),
  }),
  z.strictObject({
    ...base, type: z.literal("QUALITY_RECORDED"), source: reference("quality.csv"),
    payload: z.strictObject({ scope: z.enum(QUALITY_SCOPES), produced: amount, rejected: amount })
      .refine(({ produced, rejected }) => rejected <= produced),
  }),
  z.strictObject({ ...base, type: z.literal("SHIFT_COMPLETED"), source: reference("shifts.csv"), payload: z.strictObject({}) }),
]);

export type ReplayEvent = z.infer<typeof replayEventSchema>;
export type ReplayEventType = ReplayEvent["type"];
export const EVENT_ORDER: Record<ReplayEventType, number> = {
  SHIFT_STARTED: 0, CYCLE_COMPLETED: 1, STATE_ENDED: 2, STATE_STARTED: 3,
  CONTROLLER_MESSAGE: 4, MASTER_NOTE: 5, QUALITY_RECORDED: 6, SHIFT_COMPLETED: 7,
};
