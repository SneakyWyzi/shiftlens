import { createHash } from "node:crypto";
import type { StopEvidence } from "@/domain/investigation";
import type { ShiftKey } from "@/domain/types";
import type { StopLocator } from "../downtime-ai/contracts";
import { locateStop } from "./contracts";

export interface CanonicalShift {
  readonly shift: ShiftKey;
  readonly stops: readonly StopEvidence[];
}

export interface CanonicalStop {
  locator: StopLocator;
  fingerprint: string;
}

export function canonicalStop(shift: ShiftKey, stop: StopEvidence): CanonicalStop {
  const locator = locateStop(shift, stop.recordId);
  const messages = stop.messages.map(({ record_id, time, message }) => [record_id, time.source, message]);
  const notes = stop.notes.map(({ record_id, start, end, comment }) => [record_id, start.source, end.source, comment]);
  const evidence = [locator, stop.state, stop.start.source, stop.end.source, stop.durationSeconds, messages.sort(), notes.sort()];
  const fingerprint = createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
  return { locator, fingerprint };
}

export function resolveStop(shifts: readonly CanonicalShift[], { machineId, shiftId, stopId }: StopLocator) {
  const entry = shifts.find(({ shift }) => shift.machine_id === machineId && shift.shift_id === shiftId);
  const stop = entry?.stops.find((candidate) => candidate.recordId === stopId && candidate.state === "STOP");
  return entry && stop ? { shift: entry.shift, stop } : null;
}
