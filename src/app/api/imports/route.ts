import { protect } from "@/features/auth/http";
import { getAuthRepository } from "@/features/auth/runtime";
import { createImportHandlers } from "@/features/data-ingestion/http";
import { getImportRepository } from "@/features/data-ingestion/runtime";
import { loadParticipantShifts } from "@/features/shift-workspace/load-participant-shifts";

const handlers = createImportHandlers(getImportRepository, async () => (await loadParticipantShifts()).map(({ shift }) => shift));

export const GET = protect(getAuthRepository, "viewImports", handlers.history);
export const POST = protect(getAuthRepository, "importShifts", (request, user) => handlers.preview(request, user.id));
export const PUT = protect(getAuthRepository, "importShifts", (request, user, scope) => handlers.activate(request, user.id, scope.origin));
