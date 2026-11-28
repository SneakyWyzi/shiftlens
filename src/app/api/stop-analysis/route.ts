import "server-only";

import { createStopAnalysisHandlers } from "@/features/downtime-ai/http";
import { createOllamaProvider } from "@/features/downtime-ai/ollama";
import { loadParticipantShifts } from "@/features/shift-workspace/load-participant-shifts";

const provider = createOllamaProvider({
  baseUrl: process.env.OLLAMA_BASE_URL,
  model: process.env.OLLAMA_MODEL,
});
const handlers = createStopAnalysisHandlers(provider, loadParticipantShifts);

export const GET = handlers.GET;
export const POST = handlers.POST;
