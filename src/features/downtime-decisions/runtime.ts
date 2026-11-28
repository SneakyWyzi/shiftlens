import "server-only";

import { databasePath } from "@/lib/database";
import { openInvestigationRepository } from "./repository";

let repository: ReturnType<typeof openInvestigationRepository> | undefined;

export function getInvestigationRepository() {
  repository ??= openInvestigationRepository(databasePath());
  return repository;
}
