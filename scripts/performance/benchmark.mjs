import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { arch, cpus, release as osRelease, platform, tmpdir, totalmem } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { benchmarkKey, csvPackage } from "./fixtures.mjs";
import { registerReleaseSources } from "./register-ts.mjs";

const [action, root, argument, ...flags] = process.argv.slice(2);
if (!["run", "micro"].includes(action) || !root || !argument) {
  throw new Error("Usage: node --experimental-transform-types scripts/performance/benchmark.mjs run BUILT_RELEASE REPORT.json [--samples=24] [--port=3181]");
}
const rootPath = resolve(root);
const load = registerReleaseSources(rootPath);
const port = Number(flags.find(flag => flag.startsWith("--port="))?.split("=")[1] ?? 3181);
const samples = Number(flags.find(flag => flag.startsWith("--samples="))?.split("=")[1] ?? 24);
assert.ok(Number.isInteger(port) && port >= 3100 && port <= 65535 && port !== 4040 && port !== 11434);
assert.ok(Number.isInteger(samples) && samples >= 8 && samples <= 100);
assert.ok(!existsSync(join(rootPath, ".git")) && !existsSync(join(rootPath, ".runtime/remote-jury.sqlite")), "Use a separate release copy without operational data.");
for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  assert.ok(!existsSync(join(rootPath, file)), "The benchmark release must not contain runtime environment files.");
}
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;

function stats(values) {
  if (values.length === 0) return { n: 0, median: null, p95: null };
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = p => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(3));
  return { n: values.length, median: percentile(0.5), p95: percentile(0.95) };
}

function summarize(records) {
  const ok = records.filter(result => result.ok);
  return { ms: stats(ok.map(record => record.ms)), bytes: stats(ok.map(record => record.bytes)),
    httpErrors: records.filter(record => !record.ok && record.status !== 0).length, timeouts: records.filter(record => record.timeout).length,
    transportErrors: records.filter(record => record.status === 0 && !record.timeout).length };
}

function freshMetrics() {
  const fixture = new DatabaseSync(":memory:");
  const prototype = Object.getPrototypeOf(fixture.prepare("SELECT 1"));
  fixture.close();
  let reads = 0;
  for (const method of ["get", "all", "iterate"]) {
    const original = prototype[method];
    prototype[method] = function (...args) { reads++; return original.apply(this, args); };
  }
  return () => { const result = reads; reads = 0; return result; };
}

async function micro() {
  process.chdir(rootPath);
  process.env.SHIFTLENS_DB_PATH = argument;
  const { loadHistoricalShifts } = await load("features/data-ingestion/runtime.ts");
  const { loadParticipantBundle } = await load("features/shift-workspace/load-participant-shifts.ts");
  const { importShifts } = await load("domain/import-shifts.ts");
  const { investigateShift } = await load("domain/investigation.ts");
  const { buildSummaries } = await load("features/downtime-decisions/projections.ts");
  const { openInvestigationRepository } = await load("features/downtime-decisions/repository.ts");
  const count = freshMetrics();
  const initial = performance.now();
  const shifts = await loadHistoricalShifts();
  const historical = { cold: performance.now() - initial, coldStatements: count() };
  const measured = async (callback) => {
    const times = [], statements = [];
    for (let i = 0; i < samples; i++) {
      count();
      const started = performance.now();
      await callback();
      times.push(performance.now() - started);
      statements.push(count());
    }
    return { ms: stats(times), statements: stats(statements) };
  };
  historical.warm = await measured(loadHistoricalShifts);
  const db = new DatabaseSync(argument, { readOnly: true });
  const raw = [...await loadParticipantBundle("basic"), ...await loadParticipantBundle("advanced")];
  for (const { id } of db.prepare("SELECT id FROM import_packages WHERE activated_at IS NOT NULL").all()) {
    const files = db.prepare("SELECT filename, content FROM import_files WHERE package_id = ?").all(id);
    raw.push(...importShifts(Object.fromEntries(files.map(({ filename, content }) => [filename, Buffer.from(content).toString("utf8")]))));
  }
  db.close();
  const domain = await measured(() => raw.map(investigateShift));
  const repository = openInvestigationRepository(argument);
  const summaries = await measured(() => buildSummaries(shifts, repository.summaries ?? repository.summary));
  const planDb = new DatabaseSync(argument, { readOnly: true });
  const baselinePlan = planDb.prepare(`EXPLAIN QUERY PLAN SELECT * FROM ai_analyses
    WHERE machine_id = ? AND shift_id = ? AND stop_id = ? AND fingerprint = ? ORDER BY rowid DESC LIMIT 1`)
    .all("TPA-01", "S01", "S01-D0", "test");
  let batchPlan;
  if (repository.summaries) {
    const { SUMMARY_BATCH_SQL } = await load("features/downtime-decisions/summary-query.ts");
    batchPlan = planDb.prepare(`EXPLAIN QUERY PLAN ${SUMMARY_BATCH_SQL}`).all(JSON.stringify([["TPA-01", "S01", "S01-D0", "test"]]));
  }
  planDb.close();
  repository.close();
  console.log(JSON.stringify({ shifts: shifts.length, stops: shifts.reduce((total, shift) => total + shift.stops.length, 0),
    historical, domain, summaries, queryPlans: { single: baselinePlan.map((row) => row.detail), batch: batchPlan?.map((row) => row.detail) } }));
}

async function run() {
  assert.ok(existsSync(join(rootPath, ".next/BUILD_ID")), "Build the isolated release before measuring it.");
  const reportPath = resolve(argument);
  const scratch = mkdtempSync(join(tmpdir(), "shiftlens-perf-"));
  const database = join(scratch, "fixture.sqlite");
  const writeDatabase = join(scratch, "writes.sqlite");
  const { openAuthRepository } = await load("features/auth/repository.ts");
  const { openInvestigationRepository } = await load("features/downtime-decisions/repository.ts");
  const { canonicalStop } = await load("features/downtime-decisions/canonical.ts");
  const { validatePackage } = await load("features/data-ingestion/package.ts");
  let child;

  async function makeAccounts(path, accounts) {
    const repo = openAuthRepository(path);
    const password = randomBytes(24).toString("base64url");
    try {
      await repo.createUser("bench-admin", "Администратор замера", "admin", password);
      const admin = await repo.authenticateAdministrator("bench-admin", password);
      const users = [];
      for (const [index, role] of accounts.entries()) {
        const name = `bench-${role}-${index}`;
        await repo.createUser(name, "Участник замера", role, password, admin);
        const session = await repo.login(name, password, null);
        users.push({ role, cookie: `shiftlens_demo_session=${session.token}`, identity: repo.getSession(session.token) });
      }
      return users;
    } finally { repo.close(); }
  }

  async function request(path, { cookie, method = "GET", body, verify } = {}) {
    const start = performance.now();
    const headers = { "Accept-Encoding": "identity", ...(cookie && { Cookie: cookie }), ...(method !== "GET" && { Origin: origin }) };
    if (body && !(body instanceof FormData)) headers["Content-Type"] = "application/json";
    try {
      const response = await fetch(origin + path, { redirect: "manual", method, headers, signal: AbortSignal.timeout(30000),
        body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
      const raw = Buffer.from(await response.arrayBuffer());
      const ms = performance.now() - start;
      const text = raw.toString("utf8");
      return { status: response.status, ok: response.ok && (!verify || text.includes(verify)), ms, bytes: raw.length,
        json: response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : null };
    } catch (error) {
      return { ok: false, status: 0, timeout: error.name === "TimeoutError", ms: performance.now() - start, bytes: 0 };
    }
  }

  async function start(path) {
    const existing = await request("/login");
    assert.equal(existing.status, 0, "Benchmark port is already occupied.");
    const env = { ...process.env, SHIFTLENS_DB_PATH: path, SHIFTLENS_HTTP_DEMO: "1", SHIFTLENS_AI_DISABLED: "1", NEXT_TELEMETRY_DISABLED: "1", TZ: "UTC" };
    delete env.SHIFTLENS_HTTPS_INGRESS_TOKEN;
    delete env.SHIFTLENS_HTTPS_ORIGIN;
    child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)],
      { cwd: rootPath, env, windowsHide: true, stdio: "ignore" });
    const deadline = performance.now() + 30000;
    while (performance.now() < deadline && child.exitCode === null) {
      if ((await request("/login", { verify: "login-name" })).ok) return;
      await sleep(100);
    }
    throw new Error("Isolated production server did not start.");
  }

  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exit = once(child, "exit");
    child.kill();
    await exit;
    child = undefined;
  }

  function resources() {
    if (!child) return null;
    if (platform() === "win32") {
      const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        `Get-Process -Id ${child.pid} | Select-Object CPU,WorkingSet64,PeakWorkingSet64 | ConvertTo-Json -Compress`], { encoding: "utf8", windowsHide: true });
      if (result.status !== 0) return null;
      const data = JSON.parse(result.stdout);
      return { cpuSeconds: data.CPU, rssBytes: data.WorkingSet64, peakRssBytes: data.PeakWorkingSet64 };
    }
    try {
      const status = readFileSync(`/proc/${child.pid}/status`, "utf8");
      return { rssBytes: Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1]) * 1024, peakRssBytes: Number(status.match(/^VmHWM:\s+(\d+)/m)?.[1]) * 1024 };
    } catch { return null; }
  }

  async function preview(user, files, source = "Синтетический замер производительности") {
    const form = new FormData();
    form.set("source", source);
    for (const [filename, content] of Object.entries(files)) form.append("files", new Blob([content], { type: "text/csv" }), filename);
    return request("/api/imports", { cookie: user.cookie, method: "POST", body: form });
  }
  const activate = (user, { previewId, contentHash }) => request("/api/imports", { cookie: user.cookie, method: "PUT", body: { previewId, contentHash } });
  const locator = ({ machine_id, shift_id }, stop = 0) => ({ machineId: machine_id, shiftId: shift_id, stopId: `${shift_id}-D${stop}` });
  const snapshot = (user, key) => request("/api/stop-investigation?" + new URLSearchParams(key), { cookie: user.cookie });
  const decide = (user, key, snapshotData, category = "breakdown") => request("/api/stop-investigation", { cookie: user.cookie, method: "POST", body: {
    ...key, category, fingerprint: snapshotData.fingerprint, expectedRevision: snapshotData.decision?.revision ?? 0,
    analysisId: snapshotData.latestAnalysis?.id ?? null, explanation: "Синтетическая проверка конкурентных записей", clarificationAnswer: "",
  } });

  function populateInvestigations(path, files, user) {
    const parsed = validatePackage(Object.entries(files).map(([filename, content]) => ({ filename, content: Buffer.from(content) })));
    const repository = openInvestigationRepository(path);
    try {
      parsed.investigations.forEach(({ shift, stops }, index) => {
        const stop = stops[0];
        const key = canonicalStop(shift, stop);
        repository.storeAnalysis(key, "synthetic-benchmark", { status: "consistent", category: "breakdown", explanation: "Синтетический эталон для измерения запросов.", discrepancies: [], clarificationQuestion: null,
          evidenceReferences: [{ source: "controller", recordId: stop.messages[0].record_id, explanation: "Сигнал давления" }, { source: "master", recordId: stop.notes[0].record_id, explanation: "Ремонт соединения" }] });
        if (index % 2 === 0) repository.saveDecision(key, { ...key.locator, fingerprint: key.fingerprint, category: "breakdown",
          analysisId: repository.snapshot(key).latestAnalysis.id, expectedRevision: 0, clarificationAnswer: "", explanation: "" }, user.identity);
      });
    } finally { repository.close(); }
  }

  const report = { format: 1, release: basename(rootPath), hardware: { cpu: cpus()[0].model, logicalCpus: cpus().length, ramBytes: totalmem(), platform: platform(), osRelease: osRelease(), arch: arch(), node: process.version }, samples,
    workloads: [], concurrency: [], writeChecks: null };
  mkdirSync(dirname(reportPath), { recursive: true });
  const save = () => writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  try {
    const users = await makeAccounts(database, Array.from({ length: 20 }, (_, i) => i % 2 ? "manager" : "master"));
    let imported = 0;
    for (const limit of [0, 40, 90, 200]) {
      const imports = { preview: [], activation: [] };
      if (imported < limit) {
        await start(database);
        for (; imported < limit; imported += 10) {
          const files = csvPackage(imported, 10);
          const draft = await preview(users[0], files);
          assert.ok(draft.json?.preview?.previewId, `Synthetic preview failed at ${imported}: HTTP ${draft.status}`);
          const applied = await activate(users[0], draft.json.preview);
          assert.equal(applied.status, 200, `Synthetic activation failed at ${imported}`);
          imports.preview.push(draft); imports.activation.push(applied);
          populateInvestigations(database, files, users[0]);
        }
        await stop();
      }
      const selected = limit ? benchmarkKey(limit - 1) : {machine_id: "TPA-01", shift_id: "S01"};
      const requestPaths = {
        overview: ["/?" + new URLSearchParams({ machine: selected.machine_id, shift: selected.shift_id }), users[0], selected.shift_id],
        investigation: ["/api/stop-investigation?" + new URLSearchParams(locator(selected)), users[0], '"snapshot"'],
        analytics: ["/analytics", users[1], "Аналитика производства"],
        journal: ["/stops", users[0], "Журнал остановок"],
      };
      const runPath = ([path, user, verify]) => request(path, { cookie: user.cookie, verify });
      const cold = [];
      for (let i = 0; i < 3; i++) {
        await start(database);
        cold.push(await runPath(requestPaths.overview));
        await stop();
      }
      await start(database);
      const warm = {};
      for (const [endpoint, spec] of Object.entries(requestPaths)) {
        for (let i = 0; i < 2; i++) assert.ok((await runPath(spec)).ok, `${endpoint} warmup failed`);
        const results = [];
        for (let i = 0; i < samples; i++) results.push(await runPath(spec));
        warm[endpoint] = summarize(results);
      }
      const memory = resources();
      if (limit === 200) {
        const all = { ...requestPaths };
        for (const concurrency of [1, 5, 10, 20]) {
          const count = 60;
          const results = [];
          const before = resources();
          const started = performance.now();
          await Promise.all(users.slice(0, concurrency).map(async (user, worker) => {
            const choices = user.role === "manager" ? [all.analytics, all.investigation, all.overview]
              : [all.overview, all.investigation, all.journal];
            // Give each session the same sequence on both releases, regardless of response order.
            for (let index = worker, step = 0; index < count; index += concurrency, step++) {
              const choice = choices[step % choices.length];
              results.push(await request(choice[0], { cookie: user.cookie, verify: choice[2] }));
            }
          }));
          const elapsed = (performance.now() - started) / 1000;
          const after = resources();
          report.concurrency.push({ concurrency, requests: count, elapsedSeconds: elapsed, throughput: results.filter(item => item.ok).length / elapsed,
            ...summarize(results), resources: after, cpuCorePercent: before?.cpuSeconds !== undefined && after?.cpuSeconds !== undefined ? (after.cpuSeconds - before.cpuSeconds) / elapsed * 100 : null });
        }
      }
      await stop();
      // Fresh source process for each workload so the in-process historical cache also starts cold.
      const sub = spawnSync(process.execPath, ["--experimental-transform-types", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", process.argv[1], "micro", rootPath, database, `--samples=${samples}`],
        { encoding: "utf8", windowsHide: true, timeout: 120000 });
      assert.equal(sub.status, 0, `Microbenchmark failed for ${limit} imported shifts: ${sub.stderr}`);
      report.workloads.push({ imported: limit, coldOverview: summarize(cold), warm, importPreview: summarize(imports.preview), importActivation: summarize(imports.activation), resources: memory, micro: JSON.parse(sub.stdout) });
      save();
      console.log(`Measured ${limit + 10} shifts (${limit} imported)`);
    }

    const [one, two] = await makeAccounts(writeDatabase, ["master", "master"]);
    await start(writeDatabase);
    const files = csvPackage(0, 2);
    const [first, duplicate] = await Promise.all([preview(one, files), preview(two, files)]);
    assert.ok(first.json?.preview?.previewId && duplicate.json?.preview?.previewId);
    const duplicateWrites = await Promise.all([activate(one, first.json.preview), activate(two, duplicate.json.preview)]);
    assert.deepEqual(duplicateWrites.map(response => response.status), [200, 200]);
    assert.equal(duplicateWrites[0].json.packageId, duplicateWrites[1].json.packageId);
    assert.equal(duplicateWrites.filter(response => !response.json.alreadyActive).length, 1);

    const [collisionA, collisionB] = await Promise.all([preview(one, csvPackage(2, 2)), preview(two, csvPackage(3, 2))]);
    assert.ok(collisionA.json?.preview?.previewId && collisionB.json?.preview?.previewId);
    const collisions = await Promise.all([activate(one, collisionA.json.preview), activate(two, collisionB.json.preview)]);
    assert.deepEqual(collisions.map(response => response.status).sort(), [200, 409]);
    const history = await request("/api/imports", { cookie: one.cookie });
    assert.equal(history.json.history.flatMap(record => record.shifts).length, 4);

    const targets = Array.from({ length: 8 }, (_, i) => locator(benchmarkKey(Math.floor(i / 4)), i % 4));
    const initial = await Promise.all(targets.map(key => snapshot(one, key)));
    const independent = await Promise.all(targets.map((key, i) => decide(i % 2 ? two : one, key, initial[i].json.snapshot)));
    assert.ok(independent.every(response => response.status === 200 && response.json.snapshot.history.length === 1));
    const same = locator(benchmarkKey(0), 5);
    const baseline = (await snapshot(one, same)).json.snapshot;
    const incompatible = await Promise.all([decide(one, same, baseline, "breakdown"), decide(two, same, baseline, "changeover")]);
    assert.deepEqual(incompatible.map(response => response.status).sort(), [200, 409]);
    assert.equal((await snapshot(one, same)).json.snapshot.history.length, 1);
    report.writeChecks = { independentDecisions: independent.length, staleRevisionStatuses: incompatible.map(response => response.status),
      resultingRevisions: 1, duplicatedActivationStatuses: duplicateWrites.map(response => response.status), duplicateCreated: 1,
      conflictingImportStatuses: collisions.map(response => response.status), activeShifts: 4 };
    save();
  } finally {
    await stop();
    // scratch is the exact private directory allocated by mkdtemp above, never a deployment path.
    rmSync(scratch, { recursive: true, force: true, maxRetries: 2 });
  }
}

if (action === "micro") await micro(); else await run();
