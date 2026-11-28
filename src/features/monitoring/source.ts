import "server-only";

import { investigateShift } from "@/domain/investigation";
import { loadParticipantBundle } from "../shift-workspace/load-participant-shifts";
import type { PreparedReplay } from "./engine";
import { normalizeReplay } from "./normalize";
import { reconcileReplay } from "./reconcile";

export async function prepareS01(runId: string): Promise<PreparedReplay> {
  const dataset = (await loadParticipantBundle("basic")).find(({ shift }) => shift.shift_id === "S01" && shift.machine_id === "TPA-01");
  if (!dataset) throw new Error("Replay source unavailable");
  return { events: normalizeReplay(dataset, runId), reconcile: (live) => reconcileReplay(live, investigateShift(dataset)) };
}
