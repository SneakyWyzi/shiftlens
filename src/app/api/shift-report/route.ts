import "server-only";

import { createShiftReportHandler } from "@/features/analytics/shift-report-http";
import { protect } from "@/features/auth/http";
import { getAuthRepository } from "@/features/auth/runtime";
import { findHistoricalShift } from "@/features/data-ingestion/runtime";
import { getInvestigationRepository } from "@/features/downtime-decisions/runtime";

export const GET = protect(getAuthRepository, "viewAnalytics", createShiftReportHandler({
  findShift: findHistoricalShift,
  summaries: (stops) => getInvestigationRepository().summaries(stops),
}));
