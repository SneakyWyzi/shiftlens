import "server-only";

import type { ShiftKey } from "@/domain/types";
import { databasePath } from "@/lib/database";
import { loadParticipantShifts } from "../shift-workspace/load-participant-shifts";
import { mergeHistoricalShifts, openImportRepository } from "./repository";

let repository: ReturnType<typeof openImportRepository> | undefined;

export function getImportRepository() {
  repository ??= openImportRepository(databasePath());
  return repository;
}

export async function loadHistoricalShifts() {
  const participant = await loadParticipantShifts();
  return mergeHistoricalShifts(participant, getImportRepository().historical());
}

export async function findHistoricalShift({ machine_id, shift_id }: ShiftKey) {
  const matches = ({ shift }: { shift: ShiftKey }) => shift.machine_id === machine_id && shift.shift_id === shift_id;
  const participant = (await loadParticipantShifts()).find(matches);
  if (participant) return { entry: participant, provenance: { kind: "participant_case" as const } };

  const registry = getImportRepository();
  const source = registry.shiftProvenance({ machine_id, shift_id });
  if (!source) return null;
  const entry = registry.historical().find(matches);
  if (!entry) throw new Error("Registered shift is missing from the verified package");
  return { entry, provenance: { kind: "imported_csv" as const, ...source } };
}
