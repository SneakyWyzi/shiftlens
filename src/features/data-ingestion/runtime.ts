import "server-only";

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
