import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { appendFixtureRecords, fixtureCsv, fixtureRecords } from "../test-utils/csv-fixture";
import { importShifts, SHIFT_CSV_FILES, ShiftImportError } from "./import-shifts";
import type { ShiftCsvFile, ShiftCsvFiles } from "./import-shifts";
import { investigateShift } from "./investigation";

function loadFixtures(directory: string): ShiftCsvFiles {
  return Object.fromEntries(SHIFT_CSV_FILES.map((file) => [
    file,
    readFileSync(new URL(`../../data/${directory}/${file}`, import.meta.url), "utf8"),
  ])) as ShiftCsvFiles;
}

const basic = loadFixtures("basic/S01");

function investigateBasic(overrides: Partial<ShiftCsvFiles> = {}) {
  const [dataset] = importShifts({ ...basic, ...overrides });
  return investigateShift(dataset);
}

describe("official participant fixtures", () => {
  it("computes the S01 shift metrics at full precision", () => {
    const { metrics, timeline } = investigateBasic();
    expect(metrics).toMatchObject({
      shiftSeconds: 480 * 60,
      breakSeconds: 30 * 60,
      plannedSeconds: 450 * 60,
      runSeconds: 400 * 60,
      stopSeconds: 50 * 60,
      noSignalSeconds: 0,
      shiftSignalCoverage: 1,
      plannedSignalCoverage: 1,
      idealCycleSeconds: 30,
      activeCavities: 2,
      idealSecondsPerItem: 15,
      theoreticalMaximum: 1800,
      targetGood: 1500,
      produced: 1440,
      rejected: 72,
      good: 1368,
      shortfall: 132,
      qualityScope: "whole_shift",
      availability: 400 / 450,
      performance: 0.9,
      quality: 0.95,
    });
    expect(metrics.oee).toBeCloseTo(0.76, 14);
    expect(metrics.oee).toBeCloseTo(metrics.good * 15 / metrics.plannedSeconds, 14);
    expect(timeline.map(({ state }) => state)).toEqual(["RUN", "STOP", "RUN", "BREAK", "RUN", "STOP", "RUN"]);
  });

  it("keeps source-local timestamps and matches both sources for each S01 stop", () => {
    const { stops } = investigateBasic();
    expect(stops).toHaveLength(2);
    expect(stops[0]).toMatchObject({
      recordId: "S01-D0",
      start: { source: "2026-11-01T09:40:00+05:00" },
      end: { source: "2026-11-01T10:10:00+05:00" },
      durationSeconds: 30 * 60,
      messages: [{ record_id: "S01-A0", time: { source: "2026-11-01T09:40:07+05:00" } }],
      notes: [{
        record_id: "S01-N0",
        start: { source: "2026-11-01T09:41:00+05:00" },
        end: { source: "2026-11-01T10:10:00+05:00" },
        comment: "Устранили течь, после проверки запустились.",
      }],
    });
    expect(stops[1]).toMatchObject({
      recordId: "S01-D2",
      start: { source: "2026-11-01T14:00:00+05:00" },
      end: { source: "2026-11-01T14:20:00+05:00" },
      durationSeconds: 20 * 60,
      messages: [{ record_id: "S01-A2" }],
      notes: [{ record_id: "S01-N2" }],
    });
  });

  it("imports all nine advanced shifts and exposes S10's partial coverage and observed counts", () => {
    const shifts = importShifts(loadFixtures("advanced"));
    expect(shifts).toHaveLength(9);
    const s10 = shifts.find(({ shift }) => shift.shift_id === "S10")!;
    const { metrics, timeline } = investigateShift(s10);
    expect(metrics).toMatchObject({
      qualityScope: "observed_cycles_only",
      plannedSignalCoverage: 350 / 450,
      shiftSignalCoverage: 380 / 480,
      noSignalSeconds: 100 * 60,
      stopSeconds: 38 * 60,
      produced: 2836,
      rejected: 79,
      good: 2757,
      quality: 2757 / 2836,
      availability: null,
      performance: null,
      shortfall: null,
      oee: null,
    });
    expect(timeline).toContainEqual(expect.objectContaining({ state: "NO_SIGNAL", recordId: "S10-G" }));
  });
});

describe("timeline and evidence rules", () => {
  it("includes messages at STOP start and requires positive note overlap", () => {
    const { stops, metrics } = investigateBasic({
      "messages.csv": appendFixtureRecords(basic["messages.csv"],
        "TPA-01,S01,at-start,2026-11-01T09:40:00+05:00,Начало",
        "TPA-01,S01,at-end,2026-11-01T10:10:00+05:00,Конец",
      ),
      "notes.csv": appendFixtureRecords(basic["notes.csv"],
        "TPA-01,S01,ends-at-start,2026-11-01T09:30:00+05:00,2026-11-01T09:40:00+05:00,До остановки",
        "TPA-01,S01,partial,2026-11-01T09:39:00+05:00,2026-11-01T09:41:00+05:00,Перекрытие",
        "TPA-01,S01,starts-at-end,2026-11-01T10:10:00+05:00,2026-11-01T10:11:00+05:00,После остановки",
      ),
    });
    expect(stops[0].messages.map(({ record_id }) => record_id)).toEqual(["at-start", "S01-A0"]);
    expect(stops[0].notes.map(({ record_id }) => record_id)).toEqual(["partial", "S01-N0"]);
    expect(metrics.stopSeconds).toBe(50 * 60);
  });

  it("uses both machine and shift IDs when records share the same timestamps", () => {
    const files = Object.fromEntries(SHIFT_CSV_FILES.map((file) => {
      const rows = fixtureRecords(basic[file]).slice(1);
      const secondMachine = rows.map((row) => row.replace("TPA-01,", "TPA-99,").replace("S01-", "ALT-"));
      const secondShift = rows.map((row) => row.replaceAll("S01", "S11"));
      return [file, appendFixtureRecords(basic[file], ...secondMachine, ...secondShift)];
    })) as ShiftCsvFiles;
    const investigations = importShifts(files).map(investigateShift);
    expect(investigations.map(({ stops }) => stops[0].messages.map(({ record_id }) => record_id)))
      .toEqual([["S01-A0"], ["ALT-A0"], ["S11-A0"]]);
    expect(investigations.map(({ stops }) => stops[0].notes.map(({ record_id }) => record_id)))
      .toEqual([["S01-N0"], ["ALT-N0"], ["S11-N0"]]);
  });

  it("fills unlogged intervals with NO_SIGNAL and withholds full-shift OEE", () => {
    const { metrics, timeline } = investigateBasic({
      "states.csv": fixtureCsv(fixtureRecords(basic["states.csv"]).filter((record) => !record.includes("S01-R0"))),
    });
    expect(timeline[0]).toMatchObject({ state: "NO_SIGNAL", recordId: null, durationSeconds: 100 * 60 });
    expect(metrics).toMatchObject({
      plannedSignalCoverage: 350 / 450, stopSeconds: 50 * 60, shortfall: 132,
      availability: null, performance: null, oee: null,
    });
  });

  it("withholds production comparison and OEE when only quality scope is partial", () => {
    const { metrics } = investigateBasic({
      "quality.csv": basic["quality.csv"].replace("whole_shift", "observed_cycles_only"),
    });
    expect(metrics).toMatchObject({
      availability: 400 / 450, quality: 0.95, performance: null, shortfall: null, oee: null,
    });
  });

  it("uses the quality summary even when cycle totals differ", () => {
    const { metrics } = investigateBasic({
      "cycles.csv": basic["cycles.csv"].replace("30,2", "30,99"),
    });
    expect(metrics.produced).toBe(1440);
    expect(metrics.rejected).toBe(72);
    expect(metrics.oee).toBeCloseTo(0.76, 14);
  });

  it("reports unavailable ratios when their denominators are zero", () => {
    const { metrics } = investigateBasic({
      "states.csv": basic["states.csv"].replaceAll(",RUN", ",STOP"),
      "quality.csv": basic["quality.csv"].replace("1440,72", "0,0"),
      "cycles.csv": "machine_id,shift_id,cycle_no,end,duration_s,produced\r\n",
    });
    expect(metrics).toMatchObject({ availability: 0, performance: null, quality: null, oee: null, shortfall: 1500 });
  });
});

describe("CSV import validation", () => {
  it("reports a missing CSV file", () => {
    expect(() => importShifts({ ...basic, "cycles.csv": undefined })).toThrow(ShiftImportError);
    expect(() => importShifts({ ...basic, "cycles.csv": undefined })).toThrow(/cycles\.csv/);
  });

  it.each(["\n", "\r\n"] as const)("preserves quoted multiline Russian text with record delimiter %j", (delimiter) => {
    const notes = "\uFEFF" + fixtureCsv([
      "machine_id,shift_id,record_id,start,end,comment",
      'TPA-01,S01,quoted,2026-11-01T09:41:00+05:00,2026-11-01T10:10:00+05:00,"Мастер: ""течь"", проверили.\r\nЗапустились.\nПроверили снова."',
    ], delimiter);
    const expected = 'Мастер: "течь", проверили.\r\nЗапустились.\nПроверили снова.';
    expect(investigateBasic({ "notes.csv": notes }).stops[0].notes[0].comment).toBe(expected);
    const appended = appendFixtureRecords(notes, "TPA-01,S01,extra,2026-11-01T09:42:00+05:00,2026-11-01T10:10:00+05:00,Осмотр");
    expect(investigateBasic({ "notes.csv": appended }).stops[0].notes.map(({ comment }) => comment)).toEqual([expected, "Осмотр"]);
  });

  const invalidCases: Array<[string, ShiftCsvFile, (csv: string) => string, RegExp]> = [
    ["missing required column", "messages.csv", (csv) => csv.replace(",message", ",text"), /messages\.csv, строка 1, message/],
    ["malformed quoting", "notes.csv", (csv) => appendFixtureRecords(csv, 'TPA-01,S01,"bad'), /notes\.csv.*Некорректный CSV/],
    ["invalid source offset", "shifts.csv", (csv) => csv.replace("+05:00", "+03:00"), /shifts\.csv.*start/],
    ["invalid calendar date", "shifts.csv", (csv) => csv.replace("2026-11-01", "2026-11-31"), /shifts\.csv.*start/],
    ["unknown composite key", "messages.csv", (csv) => csv.replace("TPA-01", "TPA-99"), /messages\.csv.*machine_id \+ shift_id/],
    ["duplicate source ID", "states.csv", (csv) => csv.replace("S01-D2", "S01-D0"), /states\.csv.*record_id/],
    ["overlapping states", "states.csv", (csv) => csv.replace("S01-D0,2026-11-01T09:40", "S01-D0,2026-11-01T09:39"), /states\.csv.*Пересекающиеся/],
    ["zero-length stop", "states.csv", (csv) => csv.replace("2026-11-01T10:10:00+05:00,STOP", "2026-11-01T09:40:00+05:00,STOP"), /states\.csv.*end/],
    ["stop during a planned break", "states.csv", (csv) => csv.replace(",BREAK", ",STOP"), /states\.csv.*state/],
    ["inconsistent planned time", "shifts.csv", (csv) => csv.replace(",27000,", ",28800,"), /shifts\.csv.*planned_seconds/],
    ["zero active cavities", "shifts.csv", (csv) => csv.replace(",30,2,", ",30,0,"), /shifts\.csv.*active_cavities/],
    ["invalid reject count", "quality.csv", (csv) => csv.replace(",72", ",1441"), /quality\.csv.*rejected/],
    ["duplicate quality summary", "quality.csv", (csv) => appendFixtureRecords(csv, "TPA-01,S01,whole_shift,1440,72"), /quality\.csv.*одна сводка/],
    ["duplicate cycle number", "cycles.csv", (csv) => csv.replace(",S01,2,", ",S01,1,"), /cycles\.csv.*cycle_no/],
  ];

  it.each(invalidCases)("rejects %s", (_label, file, change, error) => {
    expect(() => importShifts({ ...basic, [file]: change(basic[file]) })).toThrow(error);
  });
});
