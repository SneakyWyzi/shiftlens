import "server-only";

import { protect } from "@/features/auth/http";
import { getAuthRepository } from "@/features/auth/runtime";
import { createInvestigationHandlers } from "@/features/downtime-decisions/http";
import { getInvestigationRepository } from "@/features/downtime-decisions/runtime";
import { loadParticipantShifts } from "@/features/shift-workspace/load-participant-shifts";

const handlers = createInvestigationHandlers(loadParticipantShifts, getInvestigationRepository);

export const GET = protect(getAuthRepository, "read", handlers.GET);
export const POST = protect(getAuthRepository, "decide", (request, user, scope) => handlers.POST(request, user, scope.origin));
