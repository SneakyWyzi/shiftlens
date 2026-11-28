import "server-only";

import { resolve, relative, isAbsolute } from "node:path";
import { openInvestigationRepository } from "./repository";

let repository: ReturnType<typeof openInvestigationRepository> | undefined;

export function getInvestigationRepository() {
  if (!repository) {
    const path = resolve(/* turbopackIgnore: true */ process.env.SHIFTLENS_DB_PATH || ".runtime/shiftlens.sqlite");
    const fromPublic = relative(resolve("public"), path);
    const insidePublic = !fromPublic || (!isAbsolute(fromPublic) && fromPublic.split(/[\\/]/)[0] !== "..");
    if (insidePublic) throw new Error("Database path must be outside public assets");
    repository = openInvestigationRepository(path);
  }
  return repository;
}
