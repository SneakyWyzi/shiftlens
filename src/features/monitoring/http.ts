import { z } from "zod";
import { protect } from "../auth/http";
import { can } from "../auth/permissions";
import type { AuthRepository } from "../auth/repository";
import { requestToken, validJsonWrite } from "../auth/request-policy";
import type { AccessScope } from "../auth/request-policy";
import { readBoundedJson } from "../downtime-ai/bounded-json";
import { INITIAL_REPLAY_CURSOR, SPEEDS } from "./contracts";
import type { ReplayCursor } from "./contracts";
import { replayTimer } from "./engine";
import type { createReplayEngine } from "./engine";
import { MAX_REPLAY_EVENTS } from "./events";

const speed = z.literal(SPEEDS);
const commandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("start"), runId: z.null(), speed }),
  z.strictObject({ action: z.enum(["pause", "resume", "reset"]), runId: z.uuid() }),
  z.strictObject({ action: z.literal("speed"), runId: z.uuid(), speed }),
  z.strictObject({ action: z.literal("seek"), runId: z.uuid(), revision: z.int().nonnegative(), virtualMs: z.int().nonnegative() }),
]);
const cache = { "Cache-Control": "private, no-store, no-transform" };
const encoder = new TextEncoder();

function readCursor(header: string | null): ReplayCursor {
  if (!header || header.length > 64) return INITIAL_REPLAY_CURSOR;
  const match = /^([^:]+):(\d+):(\d+)$/.exec(header);
  if (!match) return INITIAL_REPLAY_CURSOR;
  const [, runId, rawRevision, rawSequence] = match;
  const revision = Number(rawRevision);
  const sequence = Number(rawSequence);
  return z.uuid().safeParse(runId).success && Number.isSafeInteger(revision) && sequence <= MAX_REPLAY_EVENTS
    ? { runId, revision, sequence } : INITIAL_REPLAY_CURSOR;
}

export function createMonitoringHandlers(
  engine: ReturnType<typeof createReplayEngine>,
  getAuth: () => AuthRepository,
  scopeFor?: (headers: Headers) => AccessScope | null,
  scheduler = replayTimer,
) {
  const connections = new Map<string, number>();
  let streamCount = 0;
  const GET = protect(getAuth, "read", (request, user, scope) => {
    if (new URL(request.url).searchParams.get("session") === "1") return new Response(null, { status: 204, headers: cache });
    const owned = connections.get(user.id) ?? 0;
    if (owned >= 3 || streamCount >= 12) return Response.json({ ok: false, error: "too_many_streams" }, { status: 429, headers: cache });
    const session = requestToken(request.headers, scope);
    const auth = getAuth();
    streamCount++;
    connections.set(user.id, owned + 1);
    let cursor = readCursor(request.headers.get("Last-Event-ID"));
    let version = -1;
    let idleTicks = 0;
    let stop: (() => void) | undefined;
    let detach: (() => void) | undefined;
    let closed = false;
    function cleanup() {
      if (closed) return;
      closed = true;
      stop?.();
      detach?.();
      streamCount--;
      const remaining = (connections.get(user.id) ?? 1) - 1;
      if (remaining) connections.set(user.id, remaining);
      else connections.delete(user.id);
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        function finish() {
          if (closed) return;
          cleanup();
          controller.close();
        }
        function send(text: string) {
          controller.enqueue(encoder.encode(text));
        }
        function push() {
          if (closed) return;
          try {
            const viewer = auth.getSession(session);
            if (viewer?.id !== user.id || !can(viewer.role, "read")) {
              send("event: expired\ndata: {}\n\n");
              finish();
              return;
            }
            if ((controller.desiredSize ?? 0) <= 0) return;
            if (version === engine.version) {
              if (++idleTicks >= 20) {
                send(": heartbeat\n\n");
                idleTicks = 0;
              }
              return;
            }
            version = engine.version;
            idleTicks = 0;
            const frame = engine.frame(cursor, viewer.id, can(viewer.role, "controlReplay"));
            cursor = { runId: frame.runId, revision: frame.revision, sequence: frame.sequence };
            send(`id: ${frame.runId ? `${frame.runId}:${frame.revision}:${frame.sequence}` : ""}\nevent: snapshot\ndata: ${JSON.stringify(frame)}\n\n`);
          } catch {
            finish();
          }
        }
        if (request.signal.aborted) {
          finish();
          return;
        }
        request.signal.addEventListener("abort", finish, { once: true });
        detach = () => request.signal.removeEventListener("abort", finish);
        send("retry: 1000\n\n");
        push();
        if (!closed) stop = scheduler.every(push, 250);
      },
      cancel: cleanup,
    }, { highWaterMark: 4 });
    return new Response(stream, { headers: {
      ...cache, "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no",
    } });
  }, scopeFor);

  const POST = protect(getAuth, "controlReplay", async (request, user, scope) => {
    if (!validJsonWrite(request, scope.origin)) return Response.json({ ok: false, error: "invalid_request" }, { status: 400, headers: cache });
    const command = commandSchema.safeParse(await readBoundedJson(request, 512).catch(() => null));
    if (!command.success || new URL(request.url).search) return Response.json({ ok: false, error: "invalid_request" }, { status: 400, headers: cache });
    // The body is a control command only, with no event ingestion or metric fields.
    const result = await engine.control(command.data, user.id);
    return Response.json({ ok: result === "ok", ...(result !== "ok" && { error: result }) }, {
      status: result === "ok" ? 200 : result === "forbidden" ? 403 : result === "invalid_position" ? 400 : 409, headers: cache,
    });
  }, scopeFor);

  return { GET, POST };
}
