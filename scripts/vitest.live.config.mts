import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["scripts/ollama-evaluation.live.ts"], testTimeout: 20 * 60_000 },
});
