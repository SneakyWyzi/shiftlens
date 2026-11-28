import "server-only";

import { createStopAnalysisHandlers } from "@/features/downtime-ai/http";
import { createOllamaProvider, DEFAULT_OLLAMA_MODEL } from "@/features/downtime-ai/ollama";
import { getInvestigationRepository } from "@/features/downtime-decisions/runtime";
import { loadParticipantShifts } from "@/features/shift-workspace/load-participant-shifts";

const model = process.env.OLLAMA_MODEL?.trim() || DEFAULT_OLLAMA_MODEL;
const provider = createOllamaProvider({
  baseUrl: process.env.OLLAMA_BASE_URL,
  model,
});
const handlers = createStopAnalysisHandlers(provider, loadParticipantShifts, (stop, analysis) => {
  const repository = getInvestigationRepository();
  repository.storeAnalysis(stop, model, analysis);
  return repository.snapshot(stop);
});

export const GET = handlers.GET;
export const POST = handlers.POST;
