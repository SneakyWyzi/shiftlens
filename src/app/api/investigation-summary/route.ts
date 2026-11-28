import "server-only";

import { protect } from "@/features/auth/http";
import { getAuthRepository } from "@/features/auth/runtime";
import { createInvestigationHandlers } from "@/features/downtime-decisions/http";
import { getInvestigationRepository } from "@/features/downtime-decisions/runtime";
import { loadParticipantShifts } from "@/features/shift-workspace/load-participant-shifts";

export const GET = protect(getAuthRepository, "read", createInvestigationHandlers(loadParticipantShifts, getInvestigationRepository).summary);
