import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHIFT_CSV_FILES } from "../../domain/csv-contract";
import type { ShiftCsvFile } from "../../domain/csv-contract";
import { importShifts } from "../../domain/import-shifts";
import { investigateShift } from "../../domain/investigation";
import { openDatabase } from "../../lib/database";
import { createSnapshot, restoreSnapshot } from "../../lib/sqlite-backup";
import { appendFixtureRecords, fixtureRecords } from "../../test-utils/csv-fixture";
import { compareShifts, downtimePareto, planTotals, productionLoss } from "../analytics/calculations";
import { protect } from "../auth/http";
import { openAuthRepository } from "../auth/repository";
import { accessScope } from "../auth/request-policy";
import { createStopAnalysisHandlers } from "../downtime-ai/http";
import { canonicalStop } from "../downtime-decisions/canonical";
import { migrations } from "../downtime-decisions/migrations";
import { buildSummaries } from "../downtime-decisions/projections";
import { openInvestigationRepository } from "../downtime-decisions/repository";
import { IMPORT_LIMITS } from "./contracts";
import { createImportHandlers } from "./http";
import { validatePackage } from "./package";
import { mergeHistoricalShifts, openImportRepository } from "./repository";

const actor = "fixture-master";
const other = "fixture-other-master";
const source = "Синтетический экспорт линии";
const fixture = "src/features/data-ingestion/test-fixtures/qa-001";
const sample = Object.fromEntries(SHIFT_CSV_FILES.map((filename) => [filename, readFileSync(join(fixture, filename), "utf8")])) as Record<ShiftCsvFile, string>;
const basic = importShifts(Object.fromEntries(SHIFT_CSV_FILES.map((filename) => [filename, readFileSync(join("data/basic/S01", filename), "utf8")])));
const original = basic.map((dataset) => ({ shift: dataset.shift, ...investigateShift(dataset) }));
const reserved = basic.map(({ shift }) => shift);
const entries = (changes: Partial<typeof sample> = {}) => SHIFT_CSV_FILES.map((filename) => ({ filename, content: Buffer.from(changes[filename] ?? sample[filename], "utf8") }));
const second = (text: string) => text.replaceAll("QA-001", "QA-002").replaceAll("2027-01-10", "2027-01-11");
const combined = Object.fromEntries(SHIFT_CSV_FILES.map((filename) => {
  const csv = sample[filename];
  return [filename, appendFixtureRecords(csv, ...fixtureRecords(second(csv)).slice(1))];
})) as typeof sample;
const partialStates = appendFixtureRecords(
  sample["states.csv"].replace("08:15:00+05:00,RUN", "08:12:00+05:00,RUN"),
  "TST-TPA-11,QA-001,QA-001-U0,2027-01-10T08:12:00+05:00,2027-01-10T08:15:00+05:00,NO_SIGNAL",
);
const origin = "http://127.0.0.1:3117";
const locator = { machineId: "TST-TPA-11", shiftId: "QA-001", stopId: "QA-001-D0" };

let directory: string;
let path: string;
let now: number;
let registry: ReturnType<typeof openImportRepository>;

function seed(file: string) {
  const db = openDatabase(file);
  const insert = db.prepare("INSERT INTO users (id, username, display_name, password_hash, role, enabled, created_at) VALUES (?, ?, ?, ?, 'master', 1, ?)");
  for (const id of [actor, other]) insert.run(id, id, "Мастер проверки", "fixture-only", "2027-01-10");
  db.close();
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "shiftlens-import-test-"));
  path = join(directory, "registry.sqlite");
  now = Date.parse("2027-01-12T10:00:00Z");
  seed(path);
  registry = openImportRepository(path, () => now);
});

afterEach(() => {
  registry.close();
  rmSync(directory, { recursive: true, force: true }); // Only the private directory returned by mkdtemp above.
});

function stage(prepared = validatePackage(entries()), owner = actor) {
  return registry.stage(owner, source, prepared, reserved);
}

function apply(preview = stage(), owner = actor) {
  return registry.activate(owner, preview.previewId!, preview.contentHash, reserved);
}

describe("participant CSV contract for manual imports", () => {
  it("imports the published synthetic demo with its independently calculated metrics and suppresses duplicate activation", () => {
    const prepared = validatePackage(SHIFT_CSV_FILES.map((filename) => ({
      filename, content: readFileSync(join("examples/shift-import", filename)),
    })));
    const [entry] = prepared.investigations;
    expect(prepared.shifts).toHaveLength(1);
    expect(prepared.shifts[0]).toMatchObject({ machine_id: "DEMO-TPA-15", shift_id: "DEMO-S15-01", warnings: [] });
    expect(entry.metrics).toMatchObject({
      shiftSeconds: 3600, plannedSeconds: 3000, breakSeconds: 600, runSeconds: 2640, stopSeconds: 360,
      produced: 176, good: 168, rejected: 8, targetGood: 180, shortfall: 12,
      availability: 44 / 50, performance: 0.9, quality: 168 / 176, plannedSignalCoverage: 1,
    });
    expect(entry.metrics.oee).toBeCloseTo(0.756);
    expect(entry.stops[0].messages.map(({ record_id }) => record_id)).toEqual(["DEMO15-A1"]);
    expect(entry.stops[0].notes.map(({ record_id }) => record_id)).toEqual(["DEMO15-N1"]);
    const result = apply(stage(prepared));
    const duplicate = stage(prepared);
    expect(duplicate).toMatchObject({ existingId: result.packageId, previewId: null });
    expect(registry.history()).toHaveLength(1);
    expect(registry.historical().map(({ shift }) => shift.shift_id)).toEqual(["DEMO-S15-01"]);
  });

  it("recognizes both original bundles under the upload contract, including S10", () => {
    const packages = ["data/basic/S01", "data/advanced"].map((directory) => validatePackage(SHIFT_CSV_FILES.map((filename) => ({
      filename, content: readFileSync(join(directory, filename)),
    }))));
    expect(packages.flatMap((prepared) => prepared.shifts)).toHaveLength(10);
    expect(packages[0].shifts[0].oee).toBeCloseTo(0.76);
    const s10 = packages[1].investigations.find(({ shift }) => shift.shift_id === "S10")!;
    expect(s10.metrics).toMatchObject({ noSignalSeconds: 6000, stopSeconds: 2280, oee: null, planFulfillment: null, shortfall: null });
  });

  it("validates a multi-shift package and calculates exact source-based values", () => {
    const prepared = validatePackage(entries(combined));
    expect(prepared.shifts.map((shift) => shift.shift_id)).toEqual(["QA-001", "QA-002"]);
    expect(prepared.rows).toBe(46);
    expect(prepared.shifts[0]).toMatchObject({ coverage: 1, availability: 720 / 840, performance: 1, quality: 22 / 24, warnings: [] });
    expect(prepared.shifts[0].oee).toBeCloseTo(22 * 30 / 840);
    expect(validatePackage(entries(combined).reverse()).contentHash).toBe(prepared.contentHash);
    expect(validatePackage(entries({ ...combined, "shifts.csv": combined["shifts.csv"] + "\n" })).contentHash).not.toBe(prepared.contentHash);
  });

  it("rejects missing, duplicate, unexpected and oversized files and invalid UTF-8", () => {
    const files = entries();
    expect(() => validatePackage(files.slice(1))).toThrow(expect.objectContaining({ issue: { file: "shifts.csv", detail: "Файл отсутствует" } }));
    expect(() => validatePackage([...files, files[0]])).toThrow(/дважды/);
    expect(() => validatePackage([{ ...files[0], filename: "../shifts.csv" }, ...files.slice(1)])).toThrow(/вне списка/);
    expect(() => validatePackage([{ ...files[0], content: Buffer.alloc(IMPORT_LIMITS.fileBytes + 1) }, ...files.slice(1)])).toThrow(/размер/);
    expect(() => validatePackage([{ ...files[0], content: Buffer.from([0xff]) }, ...files.slice(1)])).toThrow(/UTF-8/);
  });

  it.each([
    ["shifts.csv", (text: string) => appendFixtureRecords(text, fixtureRecords(text)[1]), /Повторяющийся идентификатор/],
    ["quality.csv", (text: string) => text.replace("QA-001", "NO-SUCH-SHIFT"), /Смена для этого станка не найдена/],
    ["quality.csv", (text: string) => text.replace("24,2", "24,-2"), /rejected/],
    ["quality.csv", (text: string) => text.replace("24,2", "20,2"), /превышает сводку ОТК/],
    ["states.csv", (text: string) => text.replace("08:04:00+05:00,2027-01-10T08:06", "08:03:00+05:00,2027-01-10T08:06"), /Пересекающиеся интервалы/],
    ["states.csv", (text: string) => text.replace(",BREAK", ",RUN"), /расписанию перерывов/],
    ["cycles.csv", (text: string) => text.replace("08:02:00+05:00", "08:00:12+05:00"), /должно расти/],
    ["shifts.csv", (text: string) => text.replaceAll("+05:00", "+03:00"), /\+05:00/],
    ["shifts.csv", (text: string) => text.replace("target_good", "wrong"), /Нет обязательного столбца/],
    ["notes.csv", (text: string) => text.replace("Устранена", '"Устранена'), /Некорректный CSV/],
  ] as const)("rejects invalid %s with a contextual error", (filename, edit, reason) => {
    expect(() => validatePackage(entries({ [filename]: edit(sample[filename]) }))).toThrow(reason);
  });

  it("reports NO_SIGNAL and applies the same plan and OEE policy to overview and analytics", () => {
    const full = validatePackage(entries({ "states.csv": partialStates })).investigations[0];
    expect(full.metrics).toMatchObject({ noSignalSeconds: 180, oee: null, availability: null, performance: null, stopSeconds: 120, good: 22,
      planDifference: -4, shortfall: 4, planFulfillment: 22 / 26 });
    expect(compareShifts([full])[0].plan).toEqual({ good: 22, target: 26, fulfillment: 22 / 26, difference: -4 });
    expect(planTotals([full])).toMatchObject({ eligible: 1, fulfillment: 22 / 26 });
    expect(productionLoss(full.metrics)).toBeNull();
    const observed = validatePackage(entries({ "states.csv": partialStates, "quality.csv": sample["quality.csv"].replace("whole_shift,24,2", "observed_cycles_only,24,2") }));
    expect(observed.shifts[0].warnings).toHaveLength(2);
    expect(observed.investigations[0].metrics).toMatchObject({ good: 22, quality: 22 / 24, planFulfillment: null, shortfall: null, oee: null });
    expect(compareShifts(observed.investigations)[0].plan).toBeNull();
    expect(planTotals(observed.investigations).eligible).toBe(0);
  });
});

describe("persistent registry", () => {
  it("stores original package bytes and provenance only exposes activated shifts, and reopens them from disk", () => {
    const preview = stage(validatePackage(entries(combined)));
    expect(registry.historical()).toEqual([]);
    expect(registry.history()).toEqual([]);
    expect(registry.shiftProvenance({ machine_id: "TST-TPA-11", shift_id: "QA-001" })).toBeNull();
    const result = apply(preview);
    expect(apply(preview)).toEqual({ packageId: result.packageId, alreadyActive: true });
    expect(stage(validatePackage(entries(combined)))).toMatchObject({ previewId: null, existingId: result.packageId });
    const reopened = openImportRepository(path);
    try {
      expect(mergeHistoricalShifts(original, reopened.historical()).map(({ shift }) => shift.shift_id)).toEqual(["S01", "QA-001", "QA-002"]);
      expect(reopened.history()).toHaveLength(1);
      expect(reopened.history()[0]).toMatchObject({ id: result.packageId, author: "Мастер проверки", source, outcome: "valid", contentHash: preview.contentHash, schemaVersion: 1 });
      expect(reopened.history()[0].files).toHaveLength(7);
      expect(reopened.shiftProvenance({ machine_id: "TST-TPA-11", shift_id: "QA-002" })).toEqual({
        packageId: result.packageId, contentHash: preview.contentHash, packageSchemaVersion: 1, activatedAt: new Date(now).toISOString(),
      });
      expect(reopened.shiftProvenance({ machine_id: "OTHER-TPA", shift_id: "QA-002" })).toBeNull();
    } finally { reopened.close(); }
    const sql = openDatabase(path);
    try {
      const bytes = sql.prepare("SELECT content FROM import_files WHERE filename = 'shifts.csv'").get()?.content as Uint8Array;
      expect(Buffer.from(bytes)).toEqual(Buffer.from(combined["shifts.csv"]));
      expect(() => sql.exec("DELETE FROM import_packages WHERE activated_at IS NOT NULL")).toThrow(/immutable/);
      expect(() => sql.exec("UPDATE import_files SET content = content")).toThrow(/immutable/);
    } finally { sql.close(); }
  });

  it("reserves original keys and rejects a stale competing preview without partial activation", () => {
    const official = SHIFT_CSV_FILES.map((filename) => ({ filename, content: readFileSync(join("data/basic/S01", filename)) }));
    expect(stage(validatePackage(official))).toMatchObject({ previewId: null, shifts: [{ conflict: "participant" }] });
    const first = stage();
    const secondConnection = openImportRepository(path, () => now);
    try {
      const conflicting = secondConnection.stage(other, source, validatePackage(entries(combined)), reserved);
      apply(first);
      expect(() => secondConnection.activate(other, conflicting.previewId!, conflicting.contentHash, reserved)).toThrow(/Ни одна смена/);
      expect(secondConnection.historical().map(({ shift }) => shift.shift_id)).toEqual(["QA-001"]);
    } finally { secondConnection.close(); }
  });

  it("discovers a committed package through an already-warm historical reader and after reopening", () => {
    const first = stage();
    apply(first);
    const warm = registry.historical();
    const writer = openImportRepository(path, () => now);
    const extra = validatePackage(entries(Object.fromEntries(
      Object.entries(sample).map(([filename, content]) => [filename, content.replaceAll("QA-001", "QA-099")]),
    )));
    try {
      const pending = writer.stage(other, source, extra, reserved);
      expect(registry.historical()).toEqual(warm);
      writer.activate(other, pending.previewId!, pending.contentHash, reserved);
      const updated = registry.historical();
      expect(updated.map(({ shift }) => shift.shift_id).sort()).toEqual(["QA-001", "QA-099"]);
      expect(updated.find(({ shift }) => shift.shift_id === "QA-001")).toBe(warm[0]);
      const reopened = openImportRepository(path);
      try { expect(reopened.historical()).toEqual(updated); }
      finally { reopened.close(); }
    } finally { writer.close(); }
  });

  it("restores verified active package bytes and its historical projection from a WAL backup", async () => {
    const preview = stage(validatePackage(entries(combined)));
    apply(preview);
    const active = registry.historical();
    const snapshot = await createSnapshot(path, join(directory, "backups"), 2);
    const restoredPath = join(directory, "restored.sqlite");
    await restoreSnapshot(snapshot, restoredPath);
    const restored = openImportRepository(restoredPath);
    try {
      expect(restored.history()[0].contentHash).toBe(preview.contentHash);
      expect(restored.historical()).toEqual(active);
    } finally { restored.close(); }
  });

  it("binds preview to its owner, verified digest and TTL and removes expired drafts", () => {
    const preview = stage();
    expect(stage().previewId).toBe(preview.previewId);
    expect(() => apply(preview, other)).toThrow(expect.objectContaining({ status: 404 }));
    expect(() => registry.activate(actor, preview.previewId!, "a".repeat(64), reserved)).toThrow(expect.objectContaining({ status: 409 }));
    now += IMPORT_LIMITS.minutes * 60_000;
    expect(() => apply(preview)).toThrow(expect.objectContaining({ status: 410 }));
    expect(stage().previewId).not.toBe(preview.previewId);
    expect(() => apply(preview)).toThrow(expect.objectContaining({ status: 404 }));
  });

  it("rolls back earlier index writes when a later write fails", () => {
    const preview = stage(validatePackage(entries(combined)));
    const sql = openDatabase(path);
    try {
      sql.exec("CREATE TRIGGER fail_second_shift BEFORE INSERT ON imported_shifts WHEN NEW.shift_id = 'QA-002' BEGIN SELECT RAISE(ABORT, 'test write failure'); END;");
      expect(() => apply(preview)).toThrow(/test write failure/);
      expect(sql.prepare("SELECT COUNT(*) AS total FROM imported_shifts").get()?.total).toBe(0);
      expect(registry.history()).toHaveLength(0);
      sql.exec("DROP TRIGGER fail_second_shift");
      apply(preview);
      expect(registry.historical()).toHaveLength(2);
    } finally { sql.close(); }
  });

  it("verifies stored bytes again before activation if underlying data is damaged", () => {
    const preview = stage();
    const sql = openDatabase(path);
    try {
      sql.exec("DROP TRIGGER import_file_no_update"); // Simulate administrative damage in this isolated fixture.
      sql.prepare("UPDATE import_files SET content = ? WHERE package_id = ? AND filename = 'quality.csv'")
        .run(Buffer.from(sample["quality.csv"].replace("24,2", "24,3")), preview.previewId!);
      expect(() => apply(preview)).toThrow(/integrity check failed/);
      expect(registry.historical()).toEqual([]);
    } finally { sql.close(); }
  });

  it("upgrades schema v2 without changing accounts, sessions or existing decisions and audits", () => {
    const old = join(directory, "prior-v2.sqlite");
    const sql = new DatabaseSync(old);
    sql.exec(migrations.slice(0, 2).join("\n") + `PRAGMA user_version=2;
      INSERT INTO users VALUES ('old-user','prior-master','Prior','existing-password-hash','master',1,'2026-11-01');
      INSERT INTO sessions VALUES ('prior-session','old-user',10,20);
      INSERT INTO decisions VALUES ('TPA-01','S01','S01-D0','prior','breakdown',NULL,'Prior decision',NULL,'',1,'2026-11-01','2026-11-01');
      INSERT INTO decision_events VALUES ('prior-audit','TPA-01','S01','S01-D0','prior','confirmed',NULL,'breakdown',NULL,'Prior decision',NULL,'','old-user','Prior',1,'2026-11-01','master');`);
    const prior = Object.fromEntries(["users", "sessions", "decisions", "decision_events"].map((table) => [table, sql.prepare(`SELECT * FROM ${table}`).all()]));
    sql.close();
    const upgraded = openImportRepository(old);
    try { expect(upgraded.history()).toHaveLength(0); }
    finally { upgraded.close(); }
    const read = new DatabaseSync(old, { readOnly: true });
    try {
      expect(read.prepare("PRAGMA user_version").get()?.user_version).toBe(3);
      for (const [table, rows] of Object.entries(prior)) expect(read.prepare(`SELECT * FROM ${table}`).all()).toEqual(rows);
    } finally { read.close(); }
  });
});

describe("import and investigation API integration", () => {
  it("uses authenticated sessions, Origin and server-side permissions on both write stages", async () => {
    const password = randomBytes(24).toString("hex");
    const dbPath = join(directory, "http.sqlite");
    const auth = openAuthRepository(dbPath);
    const store = openImportRepository(dbPath);
    try {
      await auth.createUser("test-admin", "Admin fixture", "admin", password);
      const admin = (await auth.authenticateAdministrator("test-admin", password))!;
      await auth.createUser("test-master", "Master fixture", "master", password, admin);
      await auth.createUser("test-manager", "Manager fixture", "manager", password, admin);
      const master = (await auth.login("test-master", password, null))!.token;
      const manager = (await auth.login("test-manager", password, null))!.token;
      const handlers = createImportHandlers(() => store, async () => reserved);
      const scope = (headers: Headers) => accessScope(headers, { SHIFTLENS_HTTP_DEMO: "1" });
      const post = protect(() => auth, "importShifts", (req, user) => handlers.preview(req, user.id), scope);
      const put = protect(() => auth, "importShifts", (req, user, access) => handlers.activate(req, user.id, access.origin), scope);
      const get = protect(() => auth, "viewImports", handlers.history, scope);
      const makeRequest = (method: string, token?: string, body?: unknown, requestOrigin = origin) => new Request(`${origin}/api/imports`, { method,
        headers: { Host: "127.0.0.1:3117", Origin: requestOrigin, ...(token ? { Cookie: `shiftlens_demo_session=${token}` } : {}),
          ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}) },
        body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
      const form = new FormData();
      form.append("source", source);
      for (const { filename, content } of entries()) form.append("files", new Blob([new Uint8Array(content)]), filename);
      expect((await post(makeRequest("POST", undefined, form))).status).toBe(401);
      expect((await post(makeRequest("POST", manager, form))).status).toBe(403);
      expect((await post(makeRequest("POST", master, form, "https://untrusted.example"))).status).toBe(403);
      const large = new Request(`${origin}/api/imports`, { method: "POST", body: "--limit-test--\r\n",
        headers: { Host: "127.0.0.1:3117", Origin: origin, Cookie: `shiftlens_demo_session=${master}`,
          "Content-Type": "multipart/form-data; boundary=limit-test",
          "Content-Length": String(IMPORT_LIMITS.packageBytes + IMPORT_LIMITS.multipartOverhead + 1) } });
      expect((await post(large)).status).toBe(413);
      expect((await put(makeRequest("PUT", undefined, {}))).status).toBe(401);
      expect((await put(makeRequest("PUT", manager, {}))).status).toBe(403);
      expect((await get(makeRequest("GET", manager))).status).toBe(200);
      const response = await post(makeRequest("POST", master, form));
      expect(response.status).toBe(200);
      const { preview } = await response.json();
      const body = { previewId: preview.previewId, contentHash: preview.contentHash };
      expect((await put(makeRequest("PUT", master, body, "https://untrusted.example"))).status).toBe(403);
      expect((await put(makeRequest("PUT", master, { ...body, produced: 9000 }))).status).toBe(400);
      expect((await put(makeRequest("PUT", master, body))).status).toBe(200);
      expect((await (await get(makeRequest("GET", manager))).json()).history).toHaveLength(1);
    } finally { store.close(); auth.close(); }
  });

  it("investigates an imported STOP with both original records and feeds confirmed history and analytics", async () => {
    apply();
    const investigation = openInvestigationRepository(path);
    try {
      const all = () => mergeHistoricalShifts(original, registry.historical());
      const imported = all()[1];
      const stop = canonicalStop(imported.shift, imported.stops[0]);
      expect(imported.stops[0].messages.map((row) => row.record_id)).toEqual(["QA-001-A0"]);
      expect(imported.stops[0].notes.map((row) => row.record_id)).toEqual(["QA-001-N0"]);
      const complete = vi.fn(async () => JSON.stringify({ status: "consistent", category: "breakdown", explanation: "Обнаружена утечка.",
        evidenceReferences: [{ source: "controller", recordId: "QA-001-A0", explanation: "Сигнал давления" },
          { source: "master", recordId: "QA-001-N0", explanation: "Заметка об утечке" }], discrepancies: [], clarificationQuestion: null }));
      const handler = createStopAnalysisHandlers({ isAvailable: async () => true, complete }, async () => all(), (key, analysis) => {
        investigation.storeAnalysis(key, "fixture-provider", analysis);
        return investigation.snapshot(key);
      });
      const response = await handler.POST(new Request(`${origin}/api/stop-analysis`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(locator) }));
      expect(response.status).toBe(200);
      expect(complete).toHaveBeenCalledOnce();
      const analysis = investigation.snapshot(stop).latestAnalysis!;
      investigation.saveDecision(stop, { ...locator, fingerprint: stop.fingerprint, category: "breakdown", analysisId: analysis.id,
        expectedRevision: 0, explanation: "", clarificationAnswer: "" }, { id: actor, displayName: "Мастер", role: "master" });
      expect(investigation.snapshot(stop).history).toHaveLength(1);
      expect(downtimePareto([imported], buildSummaries([imported], investigation.summaries))).toMatchObject({ confirmed: 120, unclassified: 0 });
      expect(productionLoss(imported.metrics)).toMatchObject({ balance: 22, targetDifference: -4 });
    } finally { investigation.close(); }
  });
});
