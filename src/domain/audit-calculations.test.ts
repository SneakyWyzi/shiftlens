import { expect, it } from "vitest";
import { productionLoss } from "../features/analytics/calculations";
import { investigateShift } from "./investigation";
import { ratio } from "./oee";
import type { ShiftDataset } from "./types";

it("reconciles an independent fractional shift and keeps adjacent evidence half-open", () => {
  const at = (ms: number) => {
    const source = `2027-01-12T08:00:${(ms / 1000).toFixed(3).padStart(6, "0")}+05:00`;
    return { source, epochMs: Date.parse(source) };
  };
  const key = { machine_id: "AUDIT-TPA", shift_id: "FRACTIONAL" };
  const interval = (start: number, end: number) => ({ ...key, start: at(start), end: at(end) });
  const dataset: ShiftDataset = {
    shift: { ...interval(0, 12000), product: "Учебная деталь", planned_seconds: 9, ideal_cycle_s: 1.5, active_cavities: 3, target_good: 10 },
    plannedBreaks: [interval(9000, 12000)],
    states: [
      { ...interval(0, 2500), state: "RUN", record_id: "RUN1" },
      { ...interval(2500, 4000), state: "STOP", record_id: "STOP" },
      { ...interval(4000, 9000), state: "RUN", record_id: "RUN2" },
      { ...interval(9000, 12000), state: "BREAK", record_id: "BREAK" },
    ],
    messages: [
      { ...key, time: at(2500), record_id: "start", message: "Начало" },
      { ...key, time: at(4000), record_id: "end", message: "Конец" },
    ],
    notes: [
      { ...interval(1000, 2500), record_id: "adjacent", comment: "До остановки" },
      { ...interval(1500, 3000), record_id: "overlap", comment: "Пересечение" },
    ],
    quality: { ...key, scope: "whole_shift", produced: 12, rejected: 3 },
    cycles: [{ ...key, cycle_no: 1, end: at(2000), duration_s: 0.5, produced: 3 }],
  };
  const { metrics, stops } = investigateShift(dataset);
  expect(metrics).toMatchObject({ plannedSeconds: 9, runSeconds: 7.5, breakSeconds: 3, stopSeconds: 1.5,
    idealSecondsPerItem: 0.5, produced: 12, good: 9, rejected: 3, shortfall: 1, plannedSignalCoverage: 1 });
  expect(metrics.oee).toBeCloseTo(0.5);
  expect(stops[0].messages.map(({ record_id }) => record_id)).toEqual(["start"]);
  expect(stops[0].notes.map(({ record_id }) => record_id)).toEqual(["overlap"]);
  expect(productionLoss(metrics)).toMatchObject({ theoretical: 18, availability: 3, performance: 3, quality: 3, balance: 9 });
});

it("treats non-finite and non-positive denominators as unavailable", () => {
  for (const value of [Infinity, -Infinity, NaN, 0, -1]) expect(ratio(9, value)).toBeNull();
  expect(ratio(0, 9)).toBe(0);
});
