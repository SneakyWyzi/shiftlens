import "server-only";

import { protect } from "@/features/auth/http";
import { getAuthRepository } from "@/features/auth/runtime";
import { createStopAnalysisHandlers } from "@/features/downtime-ai/http";
import { createOllamaProvider, DEFAULT_OLLAMA_MODEL } from "@/features/downtime-ai/ollama";
import { getInvestigationRepository } from "@/features/downtime-decisions/runtime";
import { loadParticipantShifts } from "@/features/shift-workspace/load-participant-shifts";

const model = process.env.OLLAMA_MODEL?.trim() || DEFAULT_OLLAMA_MODEL;
const provider = createOllamaProvider({
  baseUrl: process.env.OLLAMA_BASE_URL,
  model,
  disabled: process.env.SHIFTLENS_AI_DISABLED === "1",
});
const handlers = createStopAnalysisHandlers(provider, loadParticipantShifts, (stop, analysis) => {
  const repository = getInvestigationRepository();
  repository.storeAnalysis(stop, model, analysis);
  return repository.snapshot(stop);
});

export const GET = protect(getAuthRepository, "analyze", handlers.GET);
export const POST = protect(getAuthRepository, "analyze", (request, user, scope) => handlers.POST(request, user.id, scope.origin));
