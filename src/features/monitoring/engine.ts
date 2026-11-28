import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { DEFAULT_SPEED } from "./contracts";
import type { Playback, ReplayAction, ReplayCursor, ReplayFrame, ReplaySpeed } from "./contracts";
import type { ReplayEvent } from "./events";
import { createLiveProjection } from "./projection";
import type { Projection } from "./projection";
import type { Reconciliation } from "./reconcile";

export interface PreparedReplay {
  events: readonly ReplayEvent[];
  reconcile: (projection: Projection) => Reconciliation;
}

export const replayTimer = {
  every: (callback: () => void, ms: number) => {
    const timer = setInterval(callback, ms);
    timer.unref();
    return () => clearInterval(timer);
  },
};

export function createReplayEngine(
  prepare: (runId: string) => Promise<PreparedReplay>,
  clock = () => performance.now(),
  scheduler = replayTimer,
) {
  let playback: Playback = "IDLE";
  let loading = false;
  let ownerId: string | null = null;
  let runId: string | null = null;
  let speed: ReplaySpeed = DEFAULT_SPEED;
  let prepared: PreparedReplay | null = null;
  let receiver: ReturnType<typeof createLiveProjection> | null = null;
  let nextEvent = 0;
  let virtualMs = 0;
  let anchorVirtual = 0;
  let anchorReal = 0;
  let version = 0;
  let revision = 0;
  let stopTimer: (() => void) | null = null;
  let reconciliation: Reconciliation | null = null;

  function canControl(userId: string) {
    return !loading && (ownerId === userId || playback === "IDLE" || playback === "COMPLETED" || playback === "ERROR");
  }

  function haltTimer() {
    stopTimer?.();
    stopTimer = null;
  }

  function canSeek(userId: string) {
    return canControl(userId) && ownerId === userId && prepared !== null && receiver !== null && playback !== "ERROR";
  }

  function releaseThrough(source: PreparedReplay, projection: NonNullable<typeof receiver>, time: number) {
    while (nextEvent < source.events.length && source.events[nextEvent].at.epochMs <= time) {
      projection.receive(source.events[nextEvent]);
      nextEvent++;
    }
    virtualMs = time;
  }

  function reconcileAtEnd(source: PreparedReplay, projection: NonNullable<typeof receiver>) {
    if (source.events.at(-1)?.type !== "SHIFT_COMPLETED") throw new Error("Shift ending missing");
    reconciliation = source.reconcile(projection.snapshot(virtualMs)!);
  }

  function fail(projection: NonNullable<typeof receiver>) {
    // Keep the clock at the last valid received event if the source fails mid-batch.
    virtualMs = Math.max(virtualMs, projection.eventsAfter(projection.sequence - 1).at(-1)?.at.epochMs ?? virtualMs);
    playback = "ERROR";
    haltTimer();
  }

  function tick() {
    if (playback !== "PLAYING" || !prepared || !receiver) return;
    const end = prepared.events.at(-1)!.at.epochMs;
    const now = Math.min(end, Math.floor(anchorVirtual + (clock() - anchorReal) * speed));
    if (now === virtualMs && receiver.sequence > 0 && now !== end) return;
    try {
      releaseThrough(prepared, receiver, now);
      if (now === end) {
        if (!reconciliation) reconcileAtEnd(prepared, receiver);
        playback = "COMPLETED";
        haltTimer();
      }
    } catch {
      fail(receiver);
    }
    version++;
  }

  function play() {
    anchorVirtual = virtualMs;
    anchorReal = clock();
    playback = "PLAYING";
    tick();
    if (playback === "PLAYING") stopTimer = scheduler.every(tick, 50);
  }

  function seek(action: Extract<ReplayAction, { action: "seek" }>, userId: string) {
    if (ownerId !== userId) return "forbidden";
    if (!canSeek(userId) || !prepared || !receiver || revision !== action.revision) return "conflict";
    const plan = prepared.events[0];
    if (plan.type !== "SHIFT_STARTED") return "conflict";
    const start = plan.at.epochMs;
    const end = plan.payload.end.epochMs;
    const target = action.virtualMs;
    if (!Number.isSafeInteger(target) || target < start || target > end) return "invalid_position";

    haltTimer();
    playback = "PAUSED";
    reconciliation = null;
    if (target < virtualMs) {
      receiver = createLiveProjection(action.runId);
      nextEvent = 0;
      virtualMs = start;
    }
    try {
      releaseThrough(prepared, receiver, target);
      if (target === end) reconcileAtEnd(prepared, receiver);
    } catch {
      fail(receiver);
    }
    revision++;
    version++;
    return "ok";
  }

  async function control(action: ReplayAction, userId: string): Promise<"ok" | "forbidden" | "conflict" | "invalid_position"> {
    if (loading) return "conflict";
    if (action.action === "start") {
      if (playback !== "IDLE") return canControl(userId) ? "conflict" : "forbidden";
      loading = true;
      ownerId = userId;
      runId = randomUUID();
      const openedRun = runId;
      speed = action.speed;
      try {
        const source = await prepare(openedRun);
        if (runId !== openedRun) return "conflict";
        if (source.events[0]?.type !== "SHIFT_STARTED") throw new Error("Shift start missing");
        prepared = source;
        receiver = createLiveProjection(openedRun);
        virtualMs = source.events[0].at.epochMs;
        play();
      } catch {
        if (runId !== openedRun) return "conflict";
        playback = "ERROR";
      } finally {
        if (runId === openedRun) {
          loading = false;
          version++;
        }
      }
      return "ok";
    }
    if (!runId || action.runId !== runId) return "conflict";
    if (!canControl(userId)) return "forbidden";
    if (action.action === "seek") return seek(action, userId);
    if (action.action === "reset") {
      clear();
      return "ok";
    }
    if ((action.action === "pause" && playback !== "PLAYING") || (action.action === "resume" && playback !== "PAUSED")
      || (action.action === "speed" && playback !== "PLAYING" && playback !== "PAUSED")) return "conflict";

    if (playback === "PLAYING") {
      tick();
      if (playback !== "PLAYING") return "conflict";
    }
    if (action.action === "pause") {
      haltTimer();
      playback = "PAUSED";
    } else if (action.action === "resume") {
      play();
    } else if (action.action === "speed") {
      speed = action.speed;
      anchorVirtual = virtualMs;
      anchorReal = clock();
    }
    version++;
    return "ok";
  }

  function clear() {
    haltTimer();
    playback = "IDLE";
    loading = false;
    speed = DEFAULT_SPEED;
    runId = ownerId = null;
    prepared = receiver = reconciliation = null;
    nextEvent = 0;
    virtualMs = 0;
    revision = 0;
    version++;
  }

  function frame(cursor: ReplayCursor, userId: string, mayControl: boolean): ReplayFrame {
    const sequence = receiver?.sequence ?? 0;
    const from = cursor.runId === runId && cursor.revision === revision && cursor.sequence <= sequence ? cursor.sequence : 0;
    return {
      runId: playback === "IDLE" ? null : runId, revision, sequence, playback, speed,
      canControl: mayControl && canControl(userId), canSeek: mayControl && canSeek(userId),
      projection: receiver?.snapshot(virtualMs) ?? null,
      reconciliation, events: receiver?.eventsAfter(from) ?? [],
    };
  }

  return { control, frame, dispose: clear, get version() { return version; } };
}
