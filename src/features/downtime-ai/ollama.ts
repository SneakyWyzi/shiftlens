import { z } from "zod";
import { readBoundedJson } from "./bounded-json";
import { AnalysisError } from "./provider";
import type { AnalysisCompletion, AnalysisProvider } from "./provider";

export const DEFAULT_OLLAMA_MODEL = "qwen3.5:9b";
export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
const HEALTH_TIMEOUT_MS = 1500;
const CHAT_TIMEOUT_MS = 60_000;

const tagsSchema = z.object({ models: z.array(z.object({ name: z.string() })) });
const chatSchema = z.object({
  done: z.literal(true),
  done_reason: z.literal("stop"),
  message: z.object({
    role: z.literal("assistant"),
    content: z.string().min(1).max(12_000),
    tool_calls: z.array(z.unknown()).max(0).optional(),
  }),
});

interface OllamaOptions {
  baseUrl?: string;
  model?: string;
  disabled?: boolean;
  timeoutMs?: number;
  request?: typeof fetch;
}

export function createOllamaProvider({
  baseUrl = DEFAULT_OLLAMA_BASE_URL, model = DEFAULT_OLLAMA_MODEL, disabled = false, timeoutMs = CHAT_TIMEOUT_MS, request = fetch,
}: OllamaOptions = {}): AnalysisProvider {
  return {
    async isAvailable() {
      if (disabled) return false;
      try {
        const response = await request(ollamaUrl(baseUrl, "tags"), {
          signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS), cache: "no-store", redirect: "error",
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          return false;
        }
        const tags = tagsSchema.parse(await readBoundedJson(response, 65_536));
        const tag = model.split("/").at(-1)?.includes(":") ? model : `${model}:latest`;
        return tags.models.some(({ name }) => name === tag);
      } catch {
        return false;
      }
    },
    async complete(input: AnalysisCompletion, signal?: AbortSignal) {
      if (disabled) throw new AnalysisError("model_unavailable");
      const deadline = AbortSignal.timeout(timeoutMs);
      const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      try {
        const response = await request(ollamaUrl(baseUrl, "chat"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            stream: false,
            think: false,
            format: input.schema,
            options: { temperature: 0, presence_penalty: 0, num_ctx: 8192, num_predict: 640 },
            messages: [
              { role: "system", content: input.system },
              { role: "user", content: input.evidenceJson },
            ],
          }),
          signal: requestSignal, cache: "no-store", redirect: "error",
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          throw new AnalysisError("model_unavailable");
        }

        try {
          return chatSchema.parse(await readBoundedJson(response, 32_768)).message.content;
        } catch (error) {
          if (error instanceof DOMException && error.name === "TimeoutError") throw new AnalysisError("timeout");
          throw new AnalysisError("invalid_result");
        }
      } catch (error) {
        if (requestSignal.aborted) throw new AnalysisError("timeout");
        throw error instanceof AnalysisError ? error : new AnalysisError("model_unavailable");
      }
    },
  };
}

function ollamaUrl(baseUrl: string, path: "chat" | "tags"): URL {
  const url = new URL(baseUrl);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    || url.username || url.password || url.search || url.hash) {
    throw new AnalysisError("model_unavailable");
  }
  url.pathname = `${url.pathname.replace(/\/$/, "")}/api/${path}`;
  return url;
}
