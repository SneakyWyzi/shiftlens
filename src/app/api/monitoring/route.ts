import "server-only";

import { getAuthRepository } from "@/features/auth/runtime";
import { createReplayEngine } from "@/features/monitoring/engine";
import { createMonitoringHandlers } from "@/features/monitoring/http";
import { prepareS01 } from "@/features/monitoring/source";

const runtime = globalThis as typeof globalThis & { shiftlensMonitoring?: ReturnType<typeof createMonitoringHandlers> };
const handlers = runtime.shiftlensMonitoring ??= createMonitoringHandlers(createReplayEngine(prepareS01), getAuthRepository);
export const { GET, POST } = handlers;
