import { z } from "zod";
import { ShiftImportError } from "../../domain/import-shifts";
import type { ShiftKey } from "@/domain/types";
import { validJsonWrite } from "../auth/request-policy";
import { IMPORT_LIMITS } from "./contracts";
import { ImportFault, validatePackage } from "./package";
import type { openImportRepository } from "./repository";

const confirmation = z.strictObject({ previewId: z.uuid(), contentHash: z.string().regex(/^[0-9a-f]{64}$/) });
const sourceSchema = z.string().trim().min(1).max(120).refine((value) => !/[\u0000-\u001f\u007f]/u.test(value));
const tooLarge = () => new ImportFault(413, { detail: "Пакет превышает допустимый размер" });

function json(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function readBody(request: Request, max: number) {
  if (!request.body) throw new ImportFault(400, { detail: "Запрос не содержит данных" });
  if (Number(request.headers.get("content-length")) > max) {
    void request.body.cancel().catch(() => {});
    throw tooLarge();
  }
  const reader = request.body.getReader();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]);
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw tooLarge();
      chunks.push(value);
    }
    if (signal.aborted) throw new ImportFault(408, { detail: "Время загрузки истекло. Повторите загрузку." });
  } catch (error) {
    abort();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

async function readUpload(request: Request) {
  const type = request.headers.get("content-type");
  if (!type || !/^multipart\/form-data\s*;/i.test(type)) throw new ImportFault(400, { detail: "Ожидается форма с файлами CSV" });
  const bytes = await readBody(request, IMPORT_LIMITS.packageBytes + IMPORT_LIMITS.multipartOverhead);
  let form: FormData;
  try { form = await new Response(bytes, { headers: { "Content-Type": type } }).formData(); }
  catch { throw new ImportFault(400, { detail: "Не удалось прочитать форму загрузки" }); }
  const files: File[] = [];
  const source = form.getAll("source");
  if (source.length > 1) throw new ImportFault(400, { detail: "Укажите один источник данных" });
  for (const [key, value] of form) {
    if (key === "source") continue;
    if (key !== "files" || typeof value === "string" || files.length >= 7) {
      throw new ImportFault(422, { detail: "Загрузите ровно семь CSV, без дополнительных полей и файлов" });
    }
    files.push(value);
  }
  const label = sourceSchema.safeParse(source[0] ?? "Ручная загрузка CSV");
  if (!label.success) throw new ImportFault(422, { field: "Источник", detail: "Укажите одно название источника длиной до 120 символов" });
  return { source: label.data, files: await Promise.all(files.map(async (file) => ({ filename: file.name, content: new Uint8Array(await file.arrayBuffer()) }))) };
}

export function createImportHandlers(repository: () => ReturnType<typeof openImportRepository>, participant: () => Promise<readonly ShiftKey[]>) {
  const busy = new Set<string>();
  async function run(actor: string, work: () => Promise<Response>) {
    if (busy.size >= 2 || busy.has(actor)) return json({ ok: false, issue: { detail: "Загрузка уже проверяется. Повторите чуть позже." } }, 429);
    busy.add(actor);
    try { return await work(); }
    catch (error) {
      if (error instanceof ImportFault) return json({ ok: false, issue: error.issue }, error.status);
      if (error instanceof ShiftImportError) return json({ ok: false, issue: { file: error.file, line: error.line, field: error.field, detail: error.detail } }, 422);
      return json({ ok: false, issue: { detail: "Хранилище импорта недоступно. Повторите запрос или обратитесь к администратору." } }, 500);
    } finally { busy.delete(actor); }
  }
  return {
    history: () => json({ ok: true, history: repository().history() }),
    preview: (request: Request, actor: string) => run(actor, async () => {
      const input = await readUpload(request);
      const prepared = validatePackage(input.files);
      return json({ ok: true, preview: repository().stage(actor, input.source, prepared, await participant()) });
    }),
    activate: (request: Request, actor: string, origin: string) => run(actor, async () => {
      const invalid = () => new ImportFault(400, { detail: "Некорректное подтверждение импорта" });
      if (!validJsonWrite(request, origin)) throw invalid();
      const body = await readBody(request, 1024);
      let value: unknown;
      try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)); }
      catch { throw invalid(); }
      const input = confirmation.safeParse(value);
      if (!input.success) throw invalid();
      const { previewId, contentHash } = input.data;
      return json({ ok: true, ...repository().activate(actor, previewId, contentHash, await participant()) });
    }),
  };
}
