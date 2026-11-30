import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "csv-parse/sync";
import { expect, it } from "vitest";
import { importShifts, SHIFT_CSV_FILES } from "../../domain/import-shifts";
import { investigateShift } from "../../domain/investigation";
import { protect } from "../auth/http";
import { openAuthRepository } from "../auth/repository";
import { accessScope } from "../auth/request-policy";
import { canonicalStop } from "../downtime-decisions/canonical";
import { openInvestigationRepository } from "../downtime-decisions/repository";
import { createShiftReportHandler } from "./shift-report-http";
import { makeShiftReport, shiftReportCsv } from "./shift-report";

const load = (directory: string, shiftId: string) => {
  const dataset = importShifts(Object.fromEntries(SHIFT_CSV_FILES.map((file) => [
    file, readFileSync(join(directory, file), "utf8"),
  ]))).find(({ shift }) => shift.shift_id === shiftId)!;
  return { shift: dataset.shift, ...investigateShift(dataset) };
};
const s01 = load("data/basic/S01", "S01");
const s10 = load("data/advanced", "S10");
const provenance = { kind: "participant_case" } as const;
const now = new Date("2027-01-12T12:00:00.000Z");
const url = "http://127.0.0.1:3281/api/shift-report?machineId=TPA-01&shiftId=S01";

it("exports canonical S01 totals with confirmed and unclassified downtime, and ignores an AI recommendation", async () => {
  const repository = openInvestigationRepository(":memory:");
  try {
    const [first, second] = s01.stops.map((stop) => canonicalStop(s01.shift, stop));
    repository.saveDecision(first, {
      ...first.locator, fingerprint: first.fingerprint, expectedRevision: 0,
      category: "breakdown", analysisId: null, explanation: "", clarificationAnswer: "",
    }, { id: "fixture-master", role: "master", displayName: "Мастер теста" });
    repository.storeAnalysis(second, "fixture", {
      category: "material_wait", status: "consistent", explanation: "Материал в пути", evidenceReferences: [], discrepancies: [], clarificationQuestion: null,
    });
    const handler = createShiftReportHandler({ findShift: async () => ({ entry: s01, provenance }), summaries: repository.summaries }, () => now);
    const result = await handler(new Request(url + "&format=json"));
    expect(result.status).toBe(200);
    expect(result.headers.get("content-disposition")).toBe('attachment; filename="shiftlens-report.json"');
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    const report = await result.json();
    expect(report).toMatchObject({
      schemaVersion: 1, generatedAt: now.toISOString(), shift: {
        machineId: "TPA-01", shiftId: "S01", product: "Корпус", startAt: "2026-11-01T08:00:00+05:00", endAt: "2026-11-01T16:00:00+05:00",
      },
      production: { targetGood: 1500, produced: 1440, good: 1368, rejected: 72, shortfall: 132 },
      timeSeconds: { planned: 27000, run: 24000, downtime: 3000, unknownSignal: 0 },
      efficiency: { availability: 400 / 450, performance: 0.90, quality: 0.95 },
      downtimeSeconds: { confirmedByCategory: { breakdown: 1800, changeover: 0, material_wait: 0, other: 0 }, unclassified: 1200 },
      dataQuality: { plannedSignalCoverage: 1, qualityScope: "whole_shift" }, provenance,
    });
    expect(report.efficiency.oee).toBeCloseTo(0.76);
    const csv = await handler(new Request(url + "&format=csv"));
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.headers.get("x-content-type-options")).toBe("nosniff");
    const [row] = parse<Record<string, string>>(await csv.text(), { columns: true, bom: true });
    expect(row).toMatchObject({ downtime_seconds: "3000", good: "1368", shortfall: "132", breakdown_seconds: "1800", unclassified_seconds: "1200" });
    expect(Number(row.oee)).toBeCloseTo(0.76);
  } finally { repository.close(); }
});

it("preserves unavailable S10 values and the scope of measured quality in both formats", () => {
  const report = makeShiftReport(s10, {}, provenance, now);
  expect(report).toMatchObject({
    production: { shortfall: null },
    timeSeconds: { downtime: 2280, unknownSignal: 6000 },
    efficiency: { oee: null, availability: null, performance: null },
    dataQuality: { qualityScope: "observed_cycles_only" },
  });
  expect(report.efficiency.quality).toBeCloseTo(0.972, 3);
  expect(report.dataQuality.plannedSignalCoverage).toBeCloseTo(7 / 9);
  const csv = shiftReportCsv(report);
  expect(csv.charCodeAt(0)).toBe(0xfeff);
  const [row] = parse(csv, { columns: true, bom: true });
  expect(row).toMatchObject({ oee: "", availability: "", performance: "", shortfall: "", unknown_signal_seconds: "6000", breakdown_seconds: "0" });
});

it.each(["=SUM(1,1)", " +1", "\tCMD", "\r\n@CMD", "\u200b＝1", "-3", '@cell";=1\r\n'])("exports formula-like product text as a single safe CSV field (%j)", (product) => {
  const report = makeShiftReport({ ...s01, shift: { ...s01.shift, product } }, {}, provenance, now);
  const rows = parse(shiftReportCsv(report), { columns: true, bom: true });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ product: "text:" + product, good: "1368" });
  expect(report.shift.product).toBe(product);
});

it("authenticates export requests with the existing manager permission and rejects invalid selectors", async () => {
  const auth = openAuthRepository(":memory:");
  try {
    const password = randomBytes(24).toString("base64url");
    await auth.createUser("report-admin", "Администратор теста", "admin", password);
    const admin = (await auth.authenticateAdministrator("report-admin", password))!;
    await auth.createUser("report-manager", "Руководитель теста", "manager", password, admin);
    await auth.createUser("report-master", "Мастер теста", "master", password, admin);
    const handler = createShiftReportHandler({
      findShift: async (key) => key.machine_id === "TPA-01" && key.shift_id === "S01" ? { entry: s01, provenance } : null,
      summaries: () => ({}),
    });
    const get = protect(() => auth, "viewAnalytics", handler, (headers) => accessScope(headers, { SHIFTLENS_HTTP_DEMO: "1" }));
    const request = (suffix: string, token?: string) => new Request(url + suffix, { headers: {
      Host: "127.0.0.1:3281", ...(token && { Cookie: `shiftlens_demo_session=${token}` }),
    } });
    expect((await get(request("&format=json"))).status).toBe(401);
    for (const user of ["master", "admin"]) {
      const session = await auth.login(`report-${user}`, password, null);
      expect((await get(request("&format=json", session!.token))).status).toBe(403);
    }
    const manager = (await auth.login("report-manager", password, null))!;
    expect((await get(request("&format=json", manager.token))).status).toBe(200);
    expect((await get(request("&format=json&shiftId=S10", manager.token))).status).toBe(400);
    expect((await get(request("&format=xml", manager.token))).status).toBe(400);
    expect((await get(request("&format=csv&debug=1", manager.token))).status).toBe(400);
    const unknown = request("&format=json", manager.token);
    expect((await get(new Request(unknown.url.replace("shiftId=S01", "shiftId=UNKNOWN"), unknown))).status).toBe(404);
  } finally { auth.close(); }
}, 15_000);
