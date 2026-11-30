import "server-only";

import { protect } from "@/features/auth/http";
import { getAuthRepository } from "@/features/auth/runtime";
import { createInvestigationHandlers } from "@/features/downtime-decisions/http";
import { getInvestigationRepository } from "@/features/downtime-decisions/runtime";
import { loadHistoricalShifts } from "@/features/data-ingestion/runtime";

export const GET = protect(getAuthRepository, "read", createInvestigationHandlers(loadHistoricalShifts, getInvestigationRepository).summary);
