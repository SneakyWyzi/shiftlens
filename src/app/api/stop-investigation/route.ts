import "server-only";

import { createInvestigationHandlers } from "@/features/downtime-decisions/http";
import { getInvestigationRepository } from "@/features/downtime-decisions/runtime";
import { loadParticipantShifts } from "@/features/shift-workspace/load-participant-shifts";

const handlers = createInvestigationHandlers(loadParticipantShifts, getInvestigationRepository);

export const GET = handlers.GET;
export const POST = handlers.POST;
