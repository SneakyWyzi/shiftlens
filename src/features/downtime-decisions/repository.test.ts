import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importShifts, SHIFT_CSV_FILES } from "../../domain/import-shifts";
import { investigateShift } from "../../domain/investigation";
import { createStopAnalysisHandlers } from "../downtime-ai/http";
import type { StopAnalysis } from "../downtime-ai/analysis-schema";
import { filterJournal, journalEntries, paginateJournal, readJournalFilters } from "../shift-workspace/journal-data";
import type { JournalFilters } from "../shift-workspace/journal-data";
import { aggregateDowntime } from "./aggregation";
import { canonicalStop } from "./canonical";
import type { DecisionInput } from "./contracts";
import { createInvestigationHandlers } from "./http";
import { buildSummaries } from "./projections";
import { migrations } from "./migrations";
import { openInvestigationRepository } from "./repository";

const shifts = ["data/basic/S01", "data/advanced"].flatMap((directory) =>
  importShifts(Object.fromEntries(SHIFT_CSV_FILES.map((name) => [name, readFileSync(join(directory, name), "utf8")])))
    .map((dataset) => ({ shift: dataset.shift, ...investigateShift(dataset) })));
const basic = shifts.find(({ shift }) => shift.shift_id === "S01")!;
const incomplete = shifts.find(({ shift }) => shift.shift_id === "S10")!;
const first = canonicalStop(basic.shift, basic.stops[0]);
const second = canonicalStop(basic.shift, basic.stops[1]);
const recommendation: StopAnalysis = {
  category: "breakdown", status: "consistent", explanation: "Падение давления и ремонт утечки.",
  evidenceReferences: [
    { source: "controller", recordId: "S01-A0", explanation: "Сообщение о давлении." },
    { source: "master", recordId: "S01-N0", explanation: "Причина потери давления установлена." },
  ],
  discrepancies: [], clarificationQuestion: null,
};
const disagreement: StopAnalysis = {
  category: null, status: "conflicting", explanation: "Источники указывают разные причины.",
  evidenceReferences: [], discrepancies: ["Причина сигнала контроллера не подтверждена."],
  clarificationQuestion: "Что послужило непосредственной причиной остановки?",
};
const defaultFilters: JournalFilters = { machine: "", shift: "", category: "", status: "", search: "", sort: "recent" };
const productionFiles = SHIFT_CSV_FILES.map((name) => join("data/basic/S01", name));

let repository: ReturnType<typeof openInvestigationRepository>;
let directory: string;
let path: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "shiftlens-persistence-"));
  path = join(directory, "test.sqlite");
  repository = openInvestigationRepository(path);
});

afterEach(() => {
  repository.close();
  for (const name of ["test.sqlite", "test.sqlite-wal", "test.sqlite-shm", "test.sqlite-journal"]) {
    const file = join(directory, name);
    if (existsSync(file)) unlinkSync(file);
  }
  rmdirSync(directory);
});

const testActor = { id: "test-supervisor", displayName: "Мастер теста", role: "master" } as const;

function saveDecision(stop: typeof first, fields: DecisionInput) {
  return repository.saveDecision(stop, fields, testActor);
}

function testInvestigationHandlers(...args: Parameters<typeof createInvestigationHandlers>) {
  const handlers = createInvestigationHandlers(...args);
  return { ...handlers, POST: (request: Request) => handlers.POST(request, testActor) };
}

function input(stop = first, fields: Partial<DecisionInput> = {}): DecisionInput {
  return {
    ...stop.locator, fingerprint: stop.fingerprint, expectedRevision: 0, category: "breakdown",
    analysisId: null, explanation: "", clarificationAnswer: "", ...fields,
  };
}

function api(body: unknown, origin?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (origin) headers.Origin = origin;
  return new Request("http://127.0.0.1/api/stop-investigation", { method: "POST", headers, body: JSON.stringify(body) });
}

describe("SQLite investigations", () => {
  it("batches current, linked and stale statuses with the same results as individual reads", () => {
    repository.storeAnalysis(first, "test", disagreement);
    const linked = repository.snapshot(first).latestAnalysis!;
    saveDecision(first, input(first, { analysisId: linked.id, explanation: "Осмотр подтвердил поломку." }));
    repository.storeAnalysis(first, "test", recommendation);
    const changed = { ...first, fingerprint: "changed-fingerprint" };
    expect(repository.summaries([])).toEqual({});
    for (const requested of [[first, second], [changed, second], Array.from({ length: 514 }, () => first)]) {
      expect(Object.values(repository.summaries(requested))).toEqual([...new Set(requested)].map((stop) => repository.summary(stop)));
    }
    expect(Object.values(repository.summaries([first]))[0]).toMatchObject({
      status: "confirmed", decisionAnalysisStatus: "conflicting", analysisStatus: "consistent",
    });
    expect(Object.values(repository.summaries([changed]))[0].status).toBe("stale");
    saveDecision(second, input(second, { category: "material_wait" }));
    expect(Object.values(repository.summaries([second]))[0]).toMatchObject({ category: "material_wait", status: "confirmed" });
  });

  it("paginates sorted journal rows while retaining full filtered totals", () => {
    const [original] = journalEntries([basic], {});
    const entries = Array.from({ length: 63 }, (_, index) => ({ ...original, key: String(index) }));
    const filters = readJournalFilters(new URLSearchParams({ shift: basic.shift.shift_id, search: "S01-D0" }));
    const all = filterJournal(entries, filters);
    const firstPage = paginateJournal(entries, filters, "invalid");
    const secondPage = paginateJournal(entries, filters, "5");
    expect(firstPage).toMatchObject({ page: 1, pages: 2, count: 63, unconfirmed: 63, seconds: all.seconds });
    expect(secondPage).toMatchObject({ page: 2, pages: 2, count: 63, unconfirmed: 63, seconds: all.seconds });
    expect([...firstPage.records, ...secondPage.records].map(({ key }) => key)).toEqual(all.records.map(({ key }) => key));
    expect(firstPage.records[0].stop).toMatchObject({ messageCount: 1, noteCount: 1 });
    expect(firstPage.records[0].stop).not.toHaveProperty("notes");
    expect(paginateJournal(entries, { ...filters, search: "no-such-event" }, "2")).toMatchObject({ count: 0, records: [], page: 1 });
  });

  it("only returns the canonical evidence of the requested stop in the investigation read", async () => {
    const handlers = testInvestigationHandlers(async () => shifts, () => repository);
    const result = await handlers.GET(new Request(`http://127.0.0.1/api/stop-investigation?${new URLSearchParams({ ...first.locator })}`));
    expect(result.status).toBe(200);
    expect(result.headers.get("Cache-Control")).toBe("private, no-store");
    const data = await result.json();
    expect(data.evidence).toEqual({ messages: basic.stops[0].messages, notes: basic.stops[0].notes });
    expect(data.snapshot.fingerprint).toBe(first.fingerprint);
  });

  it("initializes a separate versioned database and reopens persisted analyses, decision and audit", () => {
    const initial = repository.snapshot(first);
    expect(initial).toMatchObject({ decision: null, latestAnalysis: null, history: [] });
    const sql = new DatabaseSync(path);
    try { expect(sql.prepare("PRAGMA user_version").get()?.user_version).toBe(migrations.length); }
    finally { sql.close(); }

    repository.storeAnalysis(first, "mock-test-provider", recommendation);
    const analysis = repository.snapshot(first).latestAnalysis!;
    expect(analysis.analysis).toEqual(recommendation);
    const saved = saveDecision(first, input(first, { analysisId: analysis.id }));
    expect(saved.summary).toMatchObject({ status: "confirmed", category: "breakdown" });
    expect(saved.history[0]).toMatchObject({
      actorId: testActor.id, actorLabel: testActor.displayName, actorRole: testActor.role, analysisId: analysis.id, revision: 1,
      previousCategory: null, category: "breakdown", type: "confirmed",
    });
    repository.close();
    repository = openInvestigationRepository(path);
    expect(repository.snapshot(first)).toEqual(saved);
    expect(repository.snapshot(second).history).toEqual([]);
    const isolated = openInvestigationRepository(":memory:");
    try {
      expect(isolated.snapshot(first).decision).toBeNull();
    } finally {
      isolated.close();
    }
  });

  it("rolls back a decision when the audit insert fails", () => {
    const sql = new DatabaseSync(path);
    try {
      sql.exec("CREATE TRIGGER test_block_audit BEFORE INSERT ON decision_events BEGIN SELECT RAISE(ABORT, 'test failure'); END;");
      expect(() => saveDecision(first, input())).toThrow();
      expect(repository.snapshot(first)).toMatchObject({ decision: null, history: [] });
      sql.exec("DROP TRIGGER test_block_audit");
      saveDecision(first, input());
      expect(() => sql.exec("DELETE FROM decision_events")).toThrow();
      expect(() => sql.exec("UPDATE decision_events SET actor_id = 'fake'")).toThrow();
    } finally {
      sql.close();
    }
  });

  it("saves only server-validated provider output and keeps all attempts linked to revisions", async () => {
    const provider = { isAvailable: async () => true, complete: async () => JSON.stringify(recommendation) };
    const route = createStopAnalysisHandlers(provider, async () => shifts, (stop, analysis) => {
      repository.storeAnalysis(stop, "mock-test-provider", analysis);
      return repository.snapshot(stop);
    });
    const response = await route.POST(api(first.locator));
    expect(response.status).toBe(200);
    const savedAnalysis = repository.snapshot(first).latestAnalysis!;
    expect(savedAnalysis.analysis).toEqual(recommendation);
    const saved = saveDecision(first, input(first, { analysisId: savedAnalysis.id }));
    repository.storeAnalysis(first, "mock-test-provider", disagreement);
    expect(repository.snapshot(first)).toMatchObject({
      decision: saved.decision, history: saved.history, latestAnalysis: { analysis: disagreement },
    });
    expect(repository.snapshot(first).analyses).toHaveLength(2);

    const invalid = createStopAnalysisHandlers({ ...provider, complete: async () => "invalid" }, async () => shifts, () => {
      throw new Error("Invalid provider output must never reach storage");
    });
    expect((await invalid.POST(api(first.locator))).status).toBe(502);
    expect(repository.snapshot(first).analyses).toHaveLength(2);
  });

  it("requires a meaningful explanation to override a suggestion or revise an existing category", () => {
    repository.storeAnalysis(first, "mock-test-provider", recommendation);
    const analysisId = repository.snapshot(first).latestAnalysis!.id;
    const override = input(first, { analysisId, category: "other", explanation: "123456789" });
    expect(() => saveDecision(first, override)).toThrow("explanation_required");
    const saved = saveDecision(first, { ...override, explanation: "Проверка показала другую причину." });
    expect(saved.decision?.category).toBe("other");

    const correction = input(first, { analysisId, expectedRevision: 1, explanation: saved.decision!.explanation });
    expect(() => saveDecision(first, correction)).toThrow("explanation_required");
    const revised = saveDecision(first, { ...correction, explanation: "Механик подтвердил течь гидролинии." });
    expect(revised.summary).toMatchObject({ status: "corrected", category: "breakdown" });
    expect(revised.history[0]).toMatchObject({ previousCategory: "other", revision: 2, type: "revised" });
  });

  it("persists the exact clarification question and answer without changing the imported note", () => {
    const originalNotes = structuredClone(basic.stops[0].notes);
    repository.storeAnalysis(first, "mock-test-provider", disagreement);
    const analysisId = repository.snapshot(first).latestAnalysis!.id;
    const submitted = input(first, { analysisId, clarificationAnswer: "Ожидали механика 15 минут." });
    expect(() => saveDecision(first, submitted)).toThrow("explanation_required");
    const saved = saveDecision(first, { ...submitted, explanation: "Мастер уточнил ход обслуживания." });
    expect(saved.decision).toMatchObject({
      clarificationQuestion: disagreement.clarificationQuestion, clarificationAnswer: submitted.clarificationAnswer,
    });
    expect(saved.history[0]).toMatchObject({ clarificationQuestion: disagreement.clarificationQuestion, clarificationAnswer: submitted.clarificationAnswer });
    expect(basic.stops[0].notes).toEqual(originalNotes);
    expect(() => saveDecision(second, input(second, { clarificationAnswer: "Нет вопроса для этого ответа." }))).toThrow("clarification_not_allowed");
  });

  it("rejects stale revisions and deduplicates identical submissions", () => {
    const firstWrite = input();
    const saved = saveDecision(first, firstWrite);
    expect(saveDecision(first, firstWrite)).toEqual(saved);
    expect(saveDecision(first, { ...firstWrite, expectedRevision: 1 })).toEqual(saved);
    expect(() => saveDecision(first, { ...firstWrite, category: "other" })).toThrow("revision_conflict");
    expect(repository.snapshot(first).history).toHaveLength(1);
  });

  it("keeps decisions for changed evidence in history and excludes them from the new version", () => {
    saveDecision(first, input());
    const original = basic.stops[0];
    const changed = { ...original, notes: original.notes.map((note) => ({ ...note, comment: `${note.comment} Новая запись.` })) };
    const version = canonicalStop(basic.shift, changed);
    expect(version.fingerprint).not.toBe(first.fingerprint);
    const stale = repository.snapshot(version);
    expect(stale.summary).toMatchObject({ status: "stale", category: null });
    expect(stale.history).toHaveLength(1);
    expect(() => saveDecision(version, input())).toThrow("source_changed");
    const newVersion = saveDecision(version, input(version, { category: "other" }));
    expect(newVersion.history).toHaveLength(2);
    expect(newVersion.decision?.revision).toBe(1);
    expect(repository.snapshot(first).decision?.category).toBe("breakdown");
  });
});

describe("investigation API and canonical totals", () => {
  it.each(["machineId", "shiftId", "stopId"] as const)("rejects an unknown %s", async (field) => {
    const handlers = testInvestigationHandlers(async () => shifts, () => repository);
    expect((await handlers.POST(api({ ...input(), [field]: "unknown" }))).status).toBe(404);
  });

  it.each([
    { category: "invented" }, { actorId: "director" }, { role: "administrator" }, { durationSeconds: 5 },
    { output: 1 }, { oee: 1 }, { rawMessage: "tampered" }, { expectedRevision: -1 }, { expectedRevision: 1.5 },
    { explanation: "a".repeat(1001) }, { clarificationAnswer: "x".repeat(1201) },
  ])("rejects malformed or unauthorized fields %#", async (fields) => {
    const handlers = testInvestigationHandlers(async () => shifts, () => repository);
    expect((await handlers.POST(api({ ...input(), ...fields }))).status).toBe(400);
    expect(repository.snapshot(first).decision).toBeNull();
  });

  it("rejects unknown or cross-stop analyses, non-STOP IDs, spoofed origins and duplicate query fields", async () => {
    const handlers = testInvestigationHandlers(async () => shifts, () => repository);
    repository.storeAnalysis(first, "mock-test-provider", recommendation);
    const analysisId = repository.snapshot(first).latestAnalysis!.id;
    expect((await handlers.POST(api(input(second, { analysisId })))).status).toBe(409);
    expect((await handlers.POST(api(input(first, { analysisId: randomUUID() })))).status).toBe(409);
    expect((await handlers.POST(api(input(first, { analysisId: null })))).status).toBe(409);
    expect((await handlers.POST(api({ ...locateIncomplete(), stopId: "S10-G" }))).status).toBe(404);
    expect((await handlers.POST(api(input(second), "https://other.example"))).status).toBe(400);
    expect((await handlers.GET(new Request("http://127.0.0.1/api/stop-investigation?machineId=TPA-01&shiftId=S01&stopId=S01-D0&stopId=S01-D2"))).status).toBe(400);
    expect((await handlers.POST(api({ ...input(second), clarificationAnswer: "x".repeat(30_000) }))).status).toBe(400);
  });

  it("aggregates only current confirmed STOPs and preserves canonical metrics and exact file content", async () => {
    const bytes = productionFiles.map((file) => readFileSync(file));
    const metrics = structuredClone(basic.metrics);
    const totals = () => aggregateDowntime(basic, buildSummaries(shifts, repository.summaries));
    expect(totals()).toMatchObject({ registered: 3000, confirmed: 0, unclassified: 3000 });
    repository.storeAnalysis(first, "mock-test-provider", recommendation);
    expect(totals()).toMatchObject({ unclassified: 3000 });
    saveDecision(first, input(first, { analysisId: repository.snapshot(first).latestAnalysis!.id }));
    expect(totals()).toMatchObject({ categories: { breakdown: 1800 }, unclassified: 1200 });
    saveDecision(second, input(second, { category: "material_wait" }));
    expect(totals()).toMatchObject({ categories: { breakdown: 1800, material_wait: 1200 }, unclassified: 0 });
    saveDecision(first, input(first, {
      expectedRevision: 1, analysisId: repository.snapshot(first).latestAnalysis!.id,
      category: "changeover", explanation: "Демонстрационная корректировка категории.",
    }));
    expect(totals()).toMatchObject({
      registered: 3000, confirmed: 3000, unclassified: 0, categories: { breakdown: 0, material_wait: 1200, changeover: 1800 },
    });
    expect(aggregateDowntime(incomplete, buildSummaries(shifts, repository.summaries))).toMatchObject({ registered: 2280, unclassified: 2280 });
    expect(basic.metrics).toEqual(metrics);
    expect(productionFiles.map((file) => readFileSync(file))).toEqual(bytes);

    const handlers = testInvestigationHandlers(async () => shifts, () => repository);
    const result = await handlers.summary(new Request("http://127.0.0.1/api/investigation-summary?machineId=TPA-01&shiftId=S01"));
    expect(await result.json()).toMatchObject({ ok: true, totals: totals() });
  });
});

function locateIncomplete() {
  return input(canonicalStop(incomplete.shift, incomplete.stops[0]));
}

describe("cross-shift downtime journal", () => {
  it("filters, searches, sorts and totals the real STOP events consistently", () => {
    saveDecision(first, input());
    const entries = journalEntries(shifts, buildSummaries(shifts, repository.summaries));
    expect(new Set(entries.map(({ shift }) => shift.shift_id))).toHaveLength(10);
    expect(entries.every(({ stop }) => stop.state === "STOP")).toBe(true);
    const filtered = filterJournal(entries, { ...defaultFilters, machine: "TPA-01", shift: "S01" });
    expect(filtered).toMatchObject({ seconds: 3000, unconfirmed: 1 });
    expect(filtered.records).toHaveLength(2);
    expect(filterJournal(entries, { ...defaultFilters, machine: "TPA-01" }).records.every(({ shift }) => shift.machine_id === "TPA-01")).toBe(true);
    for (const search of ["S01-D0", "ПОЛОМКА", basic.stops[0].messages[0].message, basic.stops[0].notes[0].comment]) {
      expect(filterJournal(entries, { ...defaultFilters, shift: "S01", search }).records[0].stop.recordId).toBe("S01-D0");
    }
    expect(filterJournal(entries, { ...defaultFilters, category: "breakdown", status: "confirmed" })).toMatchObject({ seconds: 1800, unconfirmed: 0 });
    expect(filterJournal(entries, { ...defaultFilters, category: "unclassified", status: "confirmed" })).toEqual({ records: [], seconds: 0, unconfirmed: 0 });
    expect(filterJournal(entries, { ...defaultFilters, shift: "S01", sort: "longest" }).records[0].stop.recordId).toBe("S01-D0");
    expect(filterJournal(entries, { ...defaultFilters, shift: "S01", sort: "shortest" }).records[0].stop.recordId).toBe("S01-D2");
    expect(filterJournal(entries, { ...defaultFilters, shift: "S01", sort: "oldest" }).records[0].stop.recordId).toBe("S01-D0");
  });
});
