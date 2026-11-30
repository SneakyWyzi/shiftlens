import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { importShifts, SHIFT_CSV_FILES } from "../../domain/import-shifts";
import { investigateShift } from "../../domain/investigation";
import type { StopAnalysis } from "../downtime-ai/analysis-schema";
import { canonicalStop } from "../downtime-decisions/canonical";
import { buildSummaries } from "../downtime-decisions/projections";
import { openInvestigationRepository } from "../downtime-decisions/repository";
import { normalizeReplay } from "../monitoring/normalize";
import { createLiveProjection } from "../monitoring/projection";
import { filterJournal, journalEntries } from "../shift-workspace/journal-data";
import { compareMachines, compareShifts, dataLimitations, downtimePareto, investigationCounts, planTotals, productionLoss } from "./calculations";
import { emptyFilters, parseAnalyticsFilters, selectAnalyticsShifts, shiftKey } from "./filters";
import { loadAnalyticsFor } from "./load";

const datasets = ["data/basic/S01", "data/advanced"].flatMap((directory) => importShifts(Object.fromEntries(
  SHIFT_CSV_FILES.map((name) => [name, readFileSync(join(directory, name), "utf8")]),
)));
const shifts = datasets.map((dataset) => ({ shift: dataset.shift, ...investigateShift(dataset) }));
const [s01] = shifts;
const s10 = shifts.find(({ shift }) => shift.shift_id === "S10")!;
const actor = { id: "analytics-test", displayName: "Мастер", role: "master" } as const;
const first = canonicalStop(s01.shift, s01.stops[0]);
const second = canonicalStop(s01.shift, s01.stops[1]);

function analysis(status: "conflicting" | "insufficient"): StopAnalysis {
  return { status, category: null, explanation: "Сведения требуют проверки.", evidenceReferences: [],
    discrepancies: ["Не хватает подтверждения причины."], clarificationQuestion: "Что вызвало остановку?" };
}

describe("selected-shift production balance", () => {
  it("calculates S01 source-derived losses and reconciles the balance separately from target", () => {
    expect(s01.metrics).toMatchObject({ plannedSeconds: 27000, runSeconds: 24000, stopSeconds: 3000,
      idealSecondsPerItem: 15, produced: 1440, rejected: 72, good: 1368, shortfall: 132 });
    expect(s01.metrics.oee).toBeCloseTo(0.76, 12);
    const result = productionLoss(s01.metrics)!;
    expect(result).toMatchObject({ theoretical: 1800, running: 1600, availability: 200, performance: 160, quality: 72,
      target: 1500, balance: 1368, totalLoss: 432, targetDifference: -132, fulfillment: 0.912, drivers: ["availability"] });
    expect(result.components.map(({ share }) => share)).toEqual([200 / 432, 160 / 432, 72 / 432]);
  });

  it("uses different machine specifications without rounding fractional losses", () => {
    const [dataset] = datasets;
    const metrics = investigateShift({ ...dataset, shift: { ...dataset.shift, ideal_cycle_s: 38, active_cavities: 3 } }).metrics;
    const result = productionLoss(metrics)!;
    expect(metrics.idealSecondsPerItem).toBe(38 / 3);
    expect(result.theoretical).toBeCloseTo(27000 / (38 / 3), 12);
    expect(result.availability).toBeCloseTo(3000 / (38 / 3), 12);
    expect(result.balance).toBeCloseTo(result.good, 10);
  });

  it("keeps zero downtime and zero output valid, with no invented shares for zero loss", () => {
    const { metrics } = s01;
    const zero = productionLoss({ ...metrics, runSeconds: metrics.plannedSeconds, stopSeconds: 0, produced: 0, good: 0 })!;
    expect(zero).toMatchObject({ availability: 0, performance: 1800, quality: 0, totalLoss: 1800, balance: 0, fulfillment: 0 });
    expect(productionLoss({ ...metrics, runSeconds: metrics.plannedSeconds, produced: 1800, good: 1800 })?.components.map(({ share }) => share)).toEqual([null, null, null]);
  });

  it("rejects unusable ideal or planned times and handles a zero production target", () => {
    for (const idealSecondsPerItem of [null, 0, -1, Number.POSITIVE_INFINITY]) expect(productionLoss({ ...s01.metrics, idealSecondsPerItem })).toBeNull();
    expect(productionLoss({ ...s01.metrics, plannedSeconds: 0 })).toBeNull();
    expect(productionLoss({ ...s01.metrics, targetGood: 0 })?.fulfillment).toBeNull();
  });

  it("keeps signed gains when production exceeds nominal RUN capacity", () => {
    const result = productionLoss({ ...s01.metrics, produced: 1801, good: 1750 })!;
    expect(result).toMatchObject({ performance: -201, quality: 51, balance: 1750, totalLoss: 50, unusual: true });
    expect(result.components.every(({ share }) => share === null)).toBe(true);
  });

  it("does not use S10 as whole-shift data but retains known downtime and observed quality", () => {
    expect(productionLoss(s10.metrics)).toBeNull();
    expect(productionLoss({ ...s01.metrics, qualityScope: "observed_cycles_only" })).toBeNull();
    expect(dataLimitations(s10.metrics)).toHaveLength(2);
    expect(s10.metrics).toMatchObject({ plannedSignalCoverage: 350 / 450, noSignalSeconds: 6000, runSeconds: 18720, stopSeconds: 2280, shortfall: null });
    const [comparison] = compareShifts([s10]);
    expect(comparison).toMatchObject({ oee: null, availability: null, performance: null, plan: null, qualityScope: "observed_cycles_only" });
    expect(comparison.quality).toBeCloseTo(0.972, 3);
    expect(downtimePareto([s10], {})).toMatchObject({ known: 2280, unclassified: 2280, confirmed: 0, rows: [] });
  });
});

describe("analytics selection and aggregates", () => {
  it("validates filters, orders shifts chronologically, and selects a composite identity", () => {
    const detail = shiftKey(s10.shift);
    const filters = parseAnalyticsFilters({ machine: s10.shift.machine_id, detail, from: s10.shift.start.source.slice(0, 10) })!;
    expect(selectAnalyticsShifts(shifts, filters).selected).toBe(s10);
    expect(selectAnalyticsShifts(shifts, filters).shifts.every(({ shift }) => shift.machine_id === s10.shift.machine_id)).toBe(true);
    expect(selectAnalyticsShifts([...shifts].reverse(), emptyFilters).shifts.map(({ shift }) => shift.start.epochMs)).toEqual(
      shifts.map(({ shift }) => shift.start.epochMs).sort((a, b) => a - b));
    expect(selectAnalyticsShifts(shifts, { ...emptyFilters, from: "2099-01-01" })).toEqual({ shifts: [], selected: null });
    expect(parseAnalyticsFilters({ detail: JSON.stringify([s01.shift.shift_id]) })).toBeNull();
    expect(parseAnalyticsFilters({ from: "2026-02-29" })).toBeNull();
    expect(parseAnalyticsFilters({ from: "2026-05-01", to: "2026-04-01" })).toBeNull();
    expect(parseAnalyticsFilters({ machine: ["a", "b"] })).toBeNull();
    expect(parseAnalyticsFilters({ oee: "0.99" })).toBeNull();
  });

  it("keeps canonical OEE factors per shift and weights plan fulfillment by eligible targets", () => {
    const [comparison] = compareShifts([s01]);
    expect(comparison).toMatchObject({ oee: s01.metrics.oee, availability: 400 / 450, performance: 0.9, quality: 0.95 });
    const secondEligible = { ...s01, metrics: { ...s01.metrics, targetGood: 100, good: 50 } };
    expect(planTotals([s01, secondEligible, s10])).toEqual({ good: 1418, target: 1600, fulfillment: 1418 / 1600, eligible: 2, excluded: 1 });
    const machine = compareMachines([s01, s10]).find((row) => row.machine === s10.shift.machine_id)!;
    expect(machine.stop).toBeGreaterThanOrEqual(s10.metrics.stopSeconds);
    expect(machine.plan.excluded).toBe(1);
  });

  it("guards access before reading data and returns only authorized historical projections", async () => {
    const sources = { shifts: vi.fn(async () => shifts), summaries: vi.fn(() => ({})) };
    await expect(loadAnalyticsFor("master", emptyFilters, sources)).resolves.toBeNull();
    await expect(loadAnalyticsFor("admin", emptyFilters, sources)).resolves.toBeNull();
    expect(sources.shifts).not.toHaveBeenCalled();
    await expect(loadAnalyticsFor("manager", emptyFilters, sources)).resolves.toMatchObject({ shifts, selected: s01 });
    expect(sources.summaries).toHaveBeenCalledOnce();
  });

  it("keeps replay events and their projection out of the historical aggregates", async () => {
    const repo = openInvestigationRepository(":memory:");
    try {
      const sources = { shifts: async () => shifts, summaries: () => buildSummaries(shifts, repo.summaries) };
      const before = await loadAnalyticsFor("manager", emptyFilters, sources);
      const replay = randomUUID();
      const receiver = createLiveProjection(replay);
      const events = normalizeReplay(datasets[0], replay);
      for (const event of events) receiver.receive(event);
      expect(receiver.sequence).toBe(741);
      expect(await loadAnalyticsFor("manager", emptyFilters, sources)).toEqual(before);
    } finally { repo.close(); }
  });
});

describe("confirmed downtime and investigation status", () => {
  it("sorts confirmed durations, tracks unresolved issues, and reflects correction without changing production", () => {
    const repo = openInvestigationRepository(":memory:");
    try {
      repo.storeAnalysis(first, "test", analysis("conflicting"));
      repo.storeAnalysis(second, "test", analysis("insufficient"));
      const index = () => buildSummaries([s01], repo.summaries);
      const decision = (stop: typeof first, category: "breakdown" | "material_wait" | "changeover", expectedRevision: number) => repo.saveDecision(stop, {
        ...stop.locator, fingerprint: stop.fingerprint, expectedRevision, category, analysisId: repo.snapshot(stop).latestAnalysis!.id,
        explanation: `${expectedRevision ? "Категория уточнена" : "Решение подтверждено"} по итогам проверки.`, clarificationAnswer: "Обстоятельства уточнены у мастера.",
      }, actor);
      expect(downtimePareto([s01], index())).toMatchObject({ known: 3000, unclassified: 3000, coverage: 0, rows: [] });
      expect(investigationCounts([s01], index())).toMatchObject({ total: 2, pending: 2, conflicting: 1, insufficient: 1, resolvedConflict: 0 });
      decision(first, "breakdown", 0);
      expect(downtimePareto([s01], index())).toMatchObject({ confirmed: 1800, unclassified: 1200, coverage: 0.6 });
      decision(second, "material_wait", 0);
      expect(downtimePareto([s01], index())).toEqual({ known: 3000, confirmed: 3000, unclassified: 0, coverage: 1,
        rows: [{ category: "breakdown", seconds: 1800, cumulative: 0.6 }, { category: "material_wait", seconds: 1200, cumulative: 1 }] });
      decision(first, "changeover", 1);
      repo.storeAnalysis(first, "test", analysis("insufficient"));
      expect(downtimePareto([s01], index()).rows[0]).toEqual({ category: "changeover", seconds: 1800, cumulative: 0.6 });
      expect(investigationCounts([s01], index())).toEqual({ total: 2, confirmed: 2, pending: 0, conflicting: 0, insufficient: 0, resolvedConflict: 1, resolvedInsufficient: 1 });
      const filtered = filterJournal(journalEntries([s01], index()), { machine: s01.shift.machine_id, shift: "", category: "", status: "", search: "", sort: "recent",
        from: s01.shift.start.source.slice(0, 10), issue: "resolvedConflict" });
      expect(filtered.records.map(({ stop }) => stop.recordId)).toEqual(["S01-D0"]);
      expect(s01.metrics).toMatchObject({ shortfall: 132, stopSeconds: 3000 });
      expect(s01.metrics.oee).toBeCloseTo(0.76, 12);
    } finally { repo.close(); }
  });
});
