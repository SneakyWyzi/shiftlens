import "server-only";

import { createInvestigationHandlers } from "@/features/downtime-decisions/http";
import { getInvestigationRepository } from "@/features/downtime-decisions/runtime";
import { loadParticipantShifts } from "@/features/shift-workspace/load-participant-shifts";

export const GET = createInvestigationHandlers(loadParticipantShifts, getInvestigationRepository).summary;
