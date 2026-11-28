import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { importShifts, SHIFT_CSV_FILES } from "../../domain/import-shifts";
import { investigateShift } from "../../domain/investigation";
import { canonicalStop } from "../downtime-decisions/canonical";
import { openInvestigationRepository } from "../downtime-decisions/repository";
import { openAuthRepository } from "../auth/repository";
import { accessScope } from "../auth/request-policy";
import { INITIAL_REPLAY_CURSOR } from "./contracts";
import { createReplayEngine } from "./engine";
import { EVENT_ORDER, replayEventSchema } from "./events";
import { createMonitoringHandlers } from "./http";
import { equipmentLabel, MachineBoundary, MachineSchematic } from "./machine";
import { normalizeReplay } from "./normalize";
import { createLiveProjection } from "./projection";
import { reconcileReplay } from "./reconcile";
import { mergeReplayFrame } from "./use-monitoring";

const [dataset] = importShifts(Object.fromEntries(SHIFT_CSV_FILES.map((file) => [file, readFileSync(join("data/basic/S01", file), "utf8")])));
const historical = investigateShift(dataset);
const run = randomUUID();
const events = normalizeReplay(dataset, run);
const start = dataset.shift.start.epochMs;
const atMinute = (minute: number) => start + minute * 60_000;

function testClock() {
  let clock = 0;
  const ticks = new Set<() => void>();
  return {
    now: () => clock,
    advance(ms: number) {
      clock += ms;
      for (const tick of ticks) tick();
    },
    scheduler: { every(callback: () => void) {
      ticks.add(callback);
      return () => { ticks.delete(callback); };
    } },
    size: () => ticks.size,
  };
}

function testEngine() {
  const clock = testClock();
  const prepare = vi.fn(async (runId: string) => ({ events: normalizeReplay(dataset, runId),
    reconcile: (live: NonNullable<ReturnType<ReturnType<typeof createLiveProjection>["snapshot"]>>) => reconcileReplay(live, historical) }));
  return { clock, prepare, engine: createReplayEngine(prepare, clock.now, clock.scheduler) };
}

describe("S01 normalization and receiver", () => {
  it("uses every source cycle, state boundary, message and note with stable ordering", () => {
    expect(events).toEqual(normalizeReplay(dataset, run));
    expect(events).toHaveLength(741);
    expect(events.map(({ sequence }) => sequence)).toEqual(Array.from({ length: 741 }, (_, i) => i + 1));
    expect(events.every((event) => replayEventSchema.safeParse(event).success)).toBe(true);
    for (let i = 1; i < events.length; i++) {
      const previous = events[i - 1];
      const next = events[i];
      expect(next.at.epochMs).toBeGreaterThanOrEqual(previous.at.epochMs);
      if (previous.at.epochMs === next.at.epochMs) expect(EVENT_ORDER[next.type]).toBeGreaterThanOrEqual(EVENT_ORDER[previous.type]);
    }
    const cycles = events.filter((event) => event.type === "CYCLE_COMPLETED");
    expect(cycles.map((cycle) => [cycle.source.id, cycle.at.source, cycle.payload.produced, cycle.payload.durationSeconds]))
      .toEqual(dataset.cycles.map((row) => [String(row.cycle_no), row.end.source, row.produced, row.duration_s]));
    expect(events.filter(({ type }) => type === "STATE_STARTED").map(({ source, at }) => [source.id, at.source]))
      .toEqual(dataset.states.map((row) => [row.record_id, row.start.source]));
    expect(events.filter(({ type }) => type === "STATE_ENDED").map(({ source, at }) => [source.id, at.source]))
      .toEqual(dataset.states.map((row) => [row.record_id, row.end.source]));
    expect(events.filter(({ type }) => type === "CONTROLLER_MESSAGE").map(({ source, at }) => [source.id, at.source]))
      .toEqual(dataset.messages.map((row) => [row.record_id, row.time.source]));
    expect(events.filter(({ type }) => type === "MASTER_NOTE").map(({ source, at }) => [source.id, at.source]))
      .toEqual(dataset.notes.map((row) => [row.record_id, row.end.source]));
    expect(events.slice(-3).map(({ type }) => type)).toEqual(["STATE_ENDED", "QUALITY_RECORDED", "SHIFT_COMPLETED"]);
  });

  it("counts cycles once and rejects invalid, mismatched, future start fields and out-of-sequence events", () => {
    const projection = createLiveProjection(run);
    const firstStart = events[1];
    expect(() => projection.receive(firstStart)).toThrow();
    expect(() => projection.receive({ ...events[0], runId: randomUUID() })).toThrow();
    projection.receive(events[0]);
    expect(() => projection.receive({ ...firstStart, payload: { ...firstStart.payload, end: dataset.states[0].end } })).toThrow();
    projection.receive(firstStart);
    const firstCycle = events[2];
    expect(projection.receive(firstCycle)).toBe(true);
    expect(projection.receive(firstCycle)).toBe(false);
    expect(() => projection.receive({ ...firstCycle, payload: { ...firstCycle.payload, produced: 500 } })).toThrow();
    const duplicated = { ...firstCycle, sequence: 4, eventId: `${run}:4` };
    expect(() => projection.receive(duplicated)).toThrow();
    expect(projection.snapshot(firstCycle.at.epochMs)?.metrics.produced).toBe(2);
    expect(projection.sequence).toBe(3);
  });

  it("withholds end times, notes and quality until their own source events are due", () => {
    const projection = createLiveProjection(run);
    const drive = (at: number) => {
      for (const event of events.slice(projection.sequence).filter((item) => item.at.epochMs <= at)) projection.receive(event);
      return projection.snapshot(at)!;
    };
    const first = drive(atMinute(100));
    expect(first.machineState).toBe("STOP");
    expect(first.timeline.at(-1)).toMatchObject({ sourceId: "S01-D0", end: null });
    expect(projection.eventsAfter(0).some(({ type }) => type === "CONTROLLER_MESSAGE")).toBe(false);
    const middle = drive(atMinute(105));
    expect(middle.metrics).toMatchObject({ runSeconds: 6000, stopSeconds: 300, plannedSeconds: 6300, quality: null, oee: null, good: null, shortfall: null });
    expect(middle.metrics.produced).toBe(first.metrics.produced);
    expect(projection.eventsAfter(0).some(({ source }) => source.id === "S01-A0")).toBe(true);
    expect(JSON.stringify([middle, projection.eventsAfter(0)])).not.toContain("S01-N0");
    expect(JSON.stringify([middle, projection.eventsAfter(0)])).not.toContain("S01-D2");
    const resumed = drive(atMinute(130));
    expect(resumed.machineState).toBe("RUN");
    expect(resumed.metrics.stopSeconds).toBe(1800);
    expect(projection.eventsAfter(0).some(({ source }) => source.id === "S01-N0")).toBe(true);
    const breakStart = drive(atMinute(230));
    const duringBreak = drive(atMinute(245));
    expect(duringBreak.machineState).toBe("BREAK");
    expect(duringBreak.metrics.breakSeconds).toBe(900);
    expect(duringBreak.metrics.plannedSeconds).toBe(breakStart.metrics.plannedSeconds);
    expect(drive(atMinute(480) - 1).metrics.rejected).toBeNull();
  });

  it("reconciles the complete shift from received metrics and detects discrepancies", () => {
    const projection = createLiveProjection(run);
    events.forEach(projection.receive);
    const final = projection.snapshot(atMinute(480))!;
    expect(final.metrics).toMatchObject({
      shiftSeconds: 28800, breakSeconds: 1800, plannedSeconds: 27000, runSeconds: 24000, stopSeconds: 3000,
      produced: 1440, good: 1368, rejected: 72, availability: 400 / 450, performance: 0.9, quality: 0.95,
      targetGood: 1500, shortfall: 132, theoreticalMaximum: 1800,
    });
    expect(final.metrics.oee).toBeCloseTo(0.76, 14);
    expect(reconcileReplay(final, historical).matches).toBe(true);
    expect(reconcileReplay({ ...final, metrics: { ...final.metrics, produced: 1441 } }, historical).matches).toBe(false);
    expect(final.timeline.filter(({ state }) => state === "STOP").map(({ start, end }) => [start.source.slice(11, 16), end?.source.slice(11, 16)]))
      .toEqual([["09:40", "10:10"], ["14:00", "14:20"]]);
  });
});

describe("server playback", () => {
  it.each([[60, 480_000], [120, 240_000], [300, 96_000], [600, 48_000]] as const)("finishes at x%s after %s ms", async (speed, duration) => {
    const { engine, clock } = testEngine();
    await engine.control({ action: "start", runId: null, speed }, "master");
    clock.advance(duration - 1);
    expect(engine.frame(INITIAL_REPLAY_CURSOR, "master", true)).toMatchObject({ playback: "PLAYING", reconciliation: null });
    clock.advance(1);
    expect(engine.frame(INITIAL_REPLAY_CURSOR, "master", true)).toMatchObject({
      playback: "COMPLETED", sequence: 741, reconciliation: { matches: true },
    });
    expect(clock.size()).toBe(0);
  });

  it("freezes time and releases every event exactly once after speed change and resume", async () => {
    const { engine, clock, prepare } = testEngine();
    const startCommand = { action: "start", runId: null, speed: 300 } as const;
    const pending = engine.control(startCommand, "master");
    expect(await engine.control(startCommand, "master")).toBe("conflict");
    await pending;
    expect(prepare).toHaveBeenCalledTimes(1);
    const frame = () => engine.frame(INITIAL_REPLAY_CURSOR, "master", true);
    clock.advance(21_000);
    const before = frame();
    expect(before.projection?.machineState).toBe("STOP");
    expect(await engine.control({ action: "pause", runId: before.runId! }, "master")).toBe("ok");
    expect(clock.size()).toBe(0);
    expect(await engine.control({ action: "speed", runId: before.runId!, speed: 600 }, "master")).toBe("ok");
    clock.advance(50_000);
    expect(frame()).toMatchObject({ playback: "PAUSED", speed: 600, sequence: before.sequence,
      projection: { virtualMs: before.projection?.virtualMs } });
    await engine.control({ action: "resume", runId: before.runId! }, "master");
    clock.advance(800);
    const resumed = frame();
    expect(resumed.projection?.virtualMs).toBe(before.projection!.virtualMs + 800 * 600);
    expect(await engine.control({ action: "speed", runId: before.runId!, speed: 120 }, "master")).toBe("ok");
    expect(frame().projection?.virtualMs).toBe(resumed.projection?.virtualMs);
    clock.advance(800_000);
    expect(frame().events.map(({ sequence }) => sequence)).toEqual(events.map(({ sequence }) => sequence));
    expect(clock.size()).toBe(0);
  });

  it("restricts active resets to the owner and does not reuse run IDs or remove historical decisions", async () => {
    const store = openInvestigationRepository(":memory:");
    try {
      const stop = canonicalStop(dataset.shift, historical.stops[0]);
      const original = store.saveDecision(stop, {
        ...stop.locator, fingerprint: stop.fingerprint, expectedRevision: 0, category: "breakdown", analysisId: null, explanation: "", clarificationAnswer: "",
      }, { id: "master", displayName: "Мастер испытаний", role: "master" });
      const { engine, clock } = testEngine();
      const cursor = INITIAL_REPLAY_CURSOR;
      await engine.control({ action: "start", runId: null, speed: 300 }, "master");
      const old = engine.frame(cursor, "second-master", true);
      expect(old.canControl).toBe(false);
      expect(await engine.control({ action: "reset", runId: old.runId! }, "second-master")).toBe("forbidden");
      expect(await engine.control({ action: "reset", runId: randomUUID() }, "master")).toBe("conflict");
      await engine.control({ action: "reset", runId: old.runId! }, "master");
      expect(clock.size()).toBe(0);
      expect(engine.frame(cursor, "master", true)).toMatchObject({ playback: "IDLE", events: [], projection: null });
      await engine.control({ action: "start", runId: null, speed: 600 }, "second-master");
      expect(engine.frame(cursor, "second-master", true).runId).not.toBe(old.runId);
      engine.dispose();
      expect(clock.size()).toBe(0);
      expect(store.snapshot(stop)).toEqual(original);
    } finally { store.close(); }
  });

  it("reconnects from an event cursor without duplicating already received events", async () => {
    const { engine, clock } = testEngine();
    await engine.control({ action: "start", runId: null, speed: 300 }, "master");
    clock.advance(100);
    const cursor = INITIAL_REPLAY_CURSOR;
    const first = engine.frame(cursor, "master", true);
    clock.advance(5_000);
    const delta = engine.frame(first, "master", true);
    expect(delta.events[0].sequence).toBe(first.sequence + 1);
    const synced = mergeReplayFrame(first, delta);
    expect(synced.events).toHaveLength(delta.sequence);
    expect(mergeReplayFrame(synced, delta).events).toEqual(synced.events);
  });

  it("advances the producer cursor independently of a duplicate delivery", async () => {
    const clock = testClock();
    const engine = createReplayEngine(async (runId) => {
      const ordered = normalizeReplay(dataset, runId);
      return { events: [...ordered.slice(0, 3), ordered[2], ...ordered.slice(3)], reconcile: (live) => reconcileReplay(live, historical) };
    }, clock.now, clock.scheduler);
    await engine.control({ action: "start", runId: null, speed: 600 }, "master");
    clock.advance(48_000);
    expect(engine.frame(INITIAL_REPLAY_CURSOR, "master", true)).toMatchObject({
      playback: "COMPLETED", sequence: 741, projection: { metrics: { produced: 1440 } },
    });
  });

  it("replays each selected prefix in order and stays paused even when seeking to the end", async () => {
    const { engine, clock } = testEngine();
    await engine.control({ action: "start", runId: null, speed: 300 }, "master");
    const current = () => engine.frame(INITIAL_REPLAY_CURSOR, "master", true);
    const runId = current().runId!;
    const expected = normalizeReplay(dataset, runId);
    const minutes = [110, 130, 240, 480, 0, 110, 240, 130, 480];
    for (const minute of minutes) {
      const revision = current().revision;
      const virtualMs = atMinute(minute);
      expect(await engine.control({ action: "seek", runId, revision, virtualMs }, "master")).toBe("ok");
      const after = current();
      expect(after).toMatchObject({ revision: revision + 1, playback: "PAUSED", projection: { virtualMs } });
      expect(after.events).toEqual(expected.filter((event) => event.at.epochMs <= virtualMs));
      expect(after.projection?.metrics.produced).toBe(after.events.reduce((total, event) =>
        total + (event.type === "CYCLE_COMPLETED" ? event.payload.produced : 0), 0));
      expect(clock.size()).toBe(0);
      clock.advance(2_000);
      expect(current()).toEqual(after);
      if (minute < 480) {
        expect(after.reconciliation).toBeNull();
        expect(after.projection?.metrics).toMatchObject({ good: null, rejected: null, quality: null, oee: null, shortfall: null });
      }
      if (minute === 0) expect(after.projection).toMatchObject({
        machineState: "RUN", metrics: { produced: 0, runSeconds: 0, stopSeconds: 0, breakSeconds: 0, availability: null, performance: null },
      });
      if (minute === 110) {
        expect(after.projection).toMatchObject({ machineState: "STOP", metrics: { runSeconds: 6000, stopSeconds: 600 } });
        expect(after.projection?.timeline.at(-1)).toMatchObject({ sourceId: "S01-D0", end: null });
        expect(after.events.some(({ source }) => source.id === "S01-A0")).toBe(true);
        expect(after.events.some(({ source }) => source.id === "S01-N0")).toBe(false);
      }
      if (minute === 130) {
        expect(after.projection).toMatchObject({ machineState: "RUN", metrics: { stopSeconds: 1800 } });
        expect(after.events.some(({ source }) => source.id === "S01-N0")).toBe(true);
      }
      if (minute === 240) expect(after.projection).toMatchObject({
        machineState: "BREAK", metrics: { runSeconds: 12000, breakSeconds: 600, plannedSeconds: 13800, stopSeconds: 1800 },
      });
      if (minute === 480) {
        expect(after.reconciliation?.matches).toBe(true);
        expect(new Set(after.events.map(({ eventId }) => eventId)).size).toBe(741);
        expect(after.projection?.metrics).toMatchObject({ produced: 1440, good: 1368, rejected: 72, stopSeconds: 3000 });
        expect(after.projection?.metrics.oee).toBeCloseTo(0.76, 14);
        expect(await engine.control({ action: "resume", runId }, "master")).toBe("ok");
        expect(current()).toMatchObject({ playback: "COMPLETED", sequence: 741 });
      }
    }
  });

  it("resumes the clock at a rewound position and rejects stale or out-of-bounds seeks", async () => {
    const { engine, clock } = testEngine();
    await engine.control({ action: "start", runId: null, speed: 300 }, "master");
    const current = () => engine.frame(INITIAL_REPLAY_CURSOR, "master", true);
    const first = current();
    const runId = first.runId!;
    for (const virtualMs of [start - 1, atMinute(480) + 1, start + 0.5]) {
      expect(await engine.control({ action: "seek", runId, revision: 0, virtualMs }, "master")).toBe("invalid_position");
    }
    expect(current()).toEqual(first);
    const seek = { action: "seek", runId, revision: 0, virtualMs: atMinute(110) } as const;
    expect(await engine.control(seek, "another-master")).toBe("forbidden");
    expect(await engine.control(seek, "master")).toBe("ok");
    expect(await engine.control(seek, "master")).toBe("conflict");
    await engine.control({ action: "resume", runId }, "master");
    clock.advance(4_000);
    expect(current()).toMatchObject({
      playback: "PLAYING", projection: { virtualMs: atMinute(130), machineState: "RUN", metrics: { stopSeconds: 1800 } },
    });
  });

  it("replaces the browser journal on revision change and ignores a delayed frame from the old position", async () => {
    const { engine, clock } = testEngine();
    await engine.control({ action: "start", runId: null, speed: 600 }, "master");
    const earlyCursor = engine.frame(INITIAL_REPLAY_CURSOR, "master", true);
    clock.advance(48_000);
    const completed = engine.frame(INITIAL_REPLAY_CURSOR, "master", true);
    expect(await engine.control({ action: "seek", runId: completed.runId!, revision: 0, virtualMs: atMinute(110) }, "another-master"))
      .toBe("forbidden");
    await engine.control({ action: "seek", runId: completed.runId!, revision: 0, virtualMs: atMinute(110) }, "master");
    const rewound = engine.frame(earlyCursor, "master", true);
    expect(rewound.events[0].sequence).toBe(1);
    expect(rewound.events).toHaveLength(rewound.sequence);
    expect(mergeReplayFrame(completed, rewound)).toEqual(rewound);
    expect(mergeReplayFrame(rewound, completed)).toEqual(rewound);
    expect(engine.frame(rewound, "master", true).events).toEqual([]);
  });
});

describe("monitoring HTTP and session lifecycle", () => {
  const auth = openAuthRepository(":memory:", () => now);
  const password = randomBytes(24).toString("hex");
  let now = Date.now();
  let master: string;
  let manager: string;
  let admin: string;
  const host = "127.0.0.1:3000";
  const origin = `http://${host}`;
  const demoScope = (headers: Headers) => accessScope(headers, { SHIFTLENS_HTTP_DEMO: "1" });
  const begin = { action: "start", runId: null, speed: 300 };

  beforeAll(async () => {
    await auth.createUser("replay-admin", "Администратор", "admin", password);
    const actor = (await auth.authenticateAdministrator("replay-admin", password))!;
    await auth.createUser("replay-master", "Мастер", "master", password, actor);
    await auth.createUser("replay-manager", "Руководитель", "manager", password, actor);
    master = (await auth.login("replay-master", password, null))!.token;
    manager = (await auth.login("replay-manager", password, null))!.token;
    admin = (await auth.login("replay-admin", password, null))!.token;
  }, 15_000);
  afterAll(() => auth.close());

  function request(options: { token?: string; command?: object; site?: string; signal?: AbortSignal; lastEventId?: string } = {}) {
    const headers = new Headers({ Host: host });
    if (options.token) headers.set("Cookie", `shiftlens_demo_session=${options.token}`);
    if (options.lastEventId) headers.set("Last-Event-ID", options.lastEventId);
    if (options.command) {
      headers.set("Content-Type", "application/json");
      headers.set("Origin", options.site ?? origin);
    }
    return new Request(`${origin}/api/monitoring`, { headers, signal: options.signal,
      method: options.command ? "POST" : "GET", body: options.command ? JSON.stringify(options.command) : undefined });
  }

  it("enforces authentication, authenticated role, same-origin commands and strict identifiers", async () => {
    const { engine } = testEngine();
    const http = createMonitoringHandlers(engine, () => auth, demoScope, testClock().scheduler);
    expect((await http.GET(request())).status).toBe(401);
    expect((await http.POST(request({ command: begin }))).status).toBe(401);
    for (const user of [admin, manager]) expect((await http.POST(request({ token: user, command: begin }))).status).toBe(403);
    expect((await http.POST(request({ token: master, command: begin, site: "https://example.test" }))).status).toBe(403);
    expect((await http.POST(request({ token: master, command: { ...begin, produced: 950 } }))).status).toBe(400);
    expect((await http.POST(request({ token: master, command: { action: "reset", runId: "invalid" } }))).status).toBe(400);
    expect((await http.POST(request({ token: master, command: begin }))).status).toBe(200);
    const response = await http.GET(request({ token: manager }));
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const reader = response.body!.getReader();
    await reader.read();
    const received = new TextDecoder().decode((await reader.read()).value);
    expect(received).toContain('"canControl":false');
    expect(received).not.toContain("S01-D0");
    await reader.cancel();
    engine.dispose();
  });

  it.each(["revocation", "expiration"] as const)("ends existing SSE access on session %s", async (mode) => {
    const session = (await auth.login("replay-master", password, null))!;
    const timer = testClock();
    const { engine } = testEngine();
    const http = createMonitoringHandlers(engine, () => auth, demoScope, timer.scheduler);
    const response = await http.GET(request({ token: session.token }));
    const reader = response.body!.getReader();
    await reader.read();
    await reader.read();
    expect(timer.size()).toBe(1);
    const previous = now;
    if (mode === "revocation") auth.logout(session.token);
    else now = session.expiresAt;
    try {
      timer.advance(250);
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: expired");
      expect((await reader.read()).done).toBe(true);
      expect(timer.size()).toBe(0);
    } finally { now = previous; }
  });

  it("cleans up stream timers on disconnect without interrupting the replay clock", async () => {
    const timer = testClock();
    const { engine, clock } = testEngine();
    const http = createMonitoringHandlers(engine, () => auth, demoScope, timer.scheduler);
    await engine.control({ action: "start", runId: null, speed: 300 }, "master");
    const abort = new AbortController();
    const response = await http.GET(request({ token: manager, signal: abort.signal }));
    expect(timer.size()).toBe(1);
    abort.abort();
    expect(timer.size()).toBe(0);
    expect(response.body?.locked).toBe(false);
    clock.advance(5000);
    expect(engine.frame(INITIAL_REPLAY_CURSOR, "master", true).projection?.metrics.produced).toBeGreaterThan(0);
    engine.dispose();
  });

  it("sends a replacement snapshot to existing and reconnecting viewers after an authorized seek", async () => {
    const { engine } = testEngine();
    const timer = testClock();
    const http = createMonitoringHandlers(engine, () => auth, demoScope, timer.scheduler);
    await http.POST(request({ token: master, command: begin }));
    const getFrame = () => engine.frame(INITIAL_REPLAY_CURSOR, "master", true);
    const { runId } = getFrame();
    const stream = await http.GET(request({ token: manager }));
    const reader = stream.body!.getReader();
    await reader.read();
    const opening = new TextDecoder().decode((await reader.read()).value);
    expect(opening).toContain(`id: ${runId}:0:2`);
    const command = { action: "seek", runId, revision: 0, virtualMs: atMinute(480) };
    expect((await http.POST(request({ command }))).status).toBe(401);
    expect((await http.POST(request({ token: manager, command }))).status).toBe(403);
    expect((await http.POST(request({ token: master, command, site: "https://example.test" }))).status).toBe(403);
    expect((await http.POST(request({ token: master, command: { ...command, virtualMs: atMinute(480) + 1000 } }))).status).toBe(400);
    expect((await http.POST(request({ token: master, command }))).status).toBe(200);
    timer.advance(250);
    const ending = new TextDecoder().decode((await reader.read()).value);
    expect(ending).toContain(`id: ${runId}:1:741`);
    expect(ending).toContain("QUALITY_RECORDED");
    await reader.cancel();
    // A stored cursor for sequence 2 from revision 0 cannot suppress earlier events in revision 2.
    const rewind = { ...command, revision: 1, virtualMs: atMinute(110) };
    expect((await http.POST(request({ token: master, command: rewind }))).status).toBe(200);
    const nextStream = await http.GET(request({ token: manager, lastEventId: `${runId}:0:2` }));
    const nextReader = nextStream.body!.getReader();
    await nextReader.read();
    const resumed = new TextDecoder().decode((await nextReader.read()).value);
    expect(resumed).toContain(`id: ${runId}:2:${getFrame().sequence}`);
    expect(resumed).toContain("SHIFT_STARTED");
    expect(resumed).not.toContain("QUALITY_RECORDED");
    expect(resumed).not.toContain("S01-N0");
    await nextReader.cancel();
    engine.dispose();
  });
});

describe("isolated visualization", () => {
  it("distinguishes all equipment and playback states and supports static presentation", () => {
    expect(equipmentLabel("RUN", "PAUSED")).toBe("В работе");
    expect(equipmentLabel("STOP", "PLAYING")).toBe("Остановка");
    expect(equipmentLabel("BREAK", "PLAYING")).toBe("Плановый перерыв");
    expect(equipmentLabel(null, "COMPLETED")).toBe("Смена завершена");
    expect(renderToStaticMarkup(createElement(MachineSchematic, { state: "RUN", playback: "PAUSED" })))
      .toContain('data-cycle="mold" data-playback="PAUSED"');
    for (const state of ["STOP", "BREAK", null] as const) {
      expect(renderToStaticMarkup(createElement(MachineSchematic, { state, playback: "PLAYING" }))).not.toContain("data-cycle");
    }
    expect(renderToStaticMarkup(createElement(MachineSchematic, { state: "RUN", playback: "PLAYING" })))
      .toContain('data-cycle="mold" data-playback="PLAYING"');
    expect(readFileSync("src/app/monitoring/monitoring.css", "utf8")).toMatch(/prefers-reduced-motion: reduce[\s\S]*animation: none/);
  });

  it("keeps advancing received production after switching the illustration to the error fallback", async () => {
    const { engine, clock } = testEngine();
    await engine.control({ action: "start", runId: null, speed: 300 }, "master");
    const boundary = new MachineBoundary({ children: null });
    boundary.state = MachineBoundary.getDerivedStateFromError();
    expect(renderToStaticMarkup(boundary.render())).toContain("machine-fallback");
    const frame = () => engine.frame(INITIAL_REPLAY_CURSOR, "master", true);
    const produced = frame().projection!.metrics.produced;
    clock.advance(4000);
    expect(frame().projection?.metrics.produced).toBeGreaterThan(produced);
  });
});
