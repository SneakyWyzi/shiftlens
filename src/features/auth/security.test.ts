import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { importShifts, SHIFT_CSV_FILES } from "../../domain/import-shifts";
import { investigateShift } from "../../domain/investigation";
import { databasePath } from "../../lib/database";
import { createStopAnalysisHandlers } from "../downtime-ai/http";
import { canonicalStop } from "../downtime-decisions/canonical";
import { createInvestigationHandlers } from "../downtime-decisions/http";
import { migrations } from "../downtime-decisions/migrations";
import { openInvestigationRepository } from "../downtime-decisions/repository";
import { DecisionHistory } from "../shift-workspace/stop-panel";
import { createAuthHandlers, createLoginLimiter, protect } from "./http";
import { hashPassword, verifyPassword } from "./passwords";
import { openAuthRepository } from "./repository";
import { accessScope } from "./request-policy";

const password = randomBytes(24).toString("base64url");
const origin = "http://127.0.0.1:3000";
const demoScope = (headers: Headers) => accessScope(headers, { SHIFTLENS_HTTP_DEMO: "1" });
const [dataset] = importShifts(Object.fromEntries(SHIFT_CSV_FILES.map((name) => [name, readFileSync(join("data/basic/S01", name), "utf8")])));
const shift = { shift: dataset.shift, ...investigateShift(dataset) };
const stop = canonicalStop(shift.shift, shift.stops[0]);
const locator = new URLSearchParams({ ...stop.locator });
const testBody = {
  ...stop.locator, fingerprint: stop.fingerprint, expectedRevision: 0, category: "breakdown",
  analysisId: null, explanation: "", clarificationAnswer: "",
};

let now = Date.now();
const auth = openAuthRepository(":memory:", () => now);
const investigations = openInvestigationRepository(":memory:");
const users = { admin: "", master: "", manager: "" };
const makeAuth = () => createAuthHandlers(() => auth, demoScope);
const routes = createInvestigationHandlers(async () => [shift], () => investigations);
const protectedGet = protect(() => auth, "read", routes.GET, demoScope);
const protectedSummary = protect(() => auth, "read", routes.summary, demoScope);
const protectedPost = protect(() => auth, "decide", (request, actor, scope) => routes.POST(request, actor, scope.origin), demoScope);

function request(path: string, options: { token?: string; body?: unknown; site?: string | null; method?: string; extra?: Record<string, string> } = {}) {
  const headers = new Headers({ Host: "127.0.0.1:3000", ...options.extra });
  if (options.token) headers.set("Cookie", `shiftlens_demo_session=${options.token}`);
  if (options.site !== null) headers.set("Origin", options.site ?? origin);
  if (options.body) headers.set("Content-Type", "application/json");
  return new Request(origin + path, { headers, method: options.method ?? (options.body ? "POST" : "GET"), body: options.body === undefined ? undefined : JSON.stringify(options.body) });
}

beforeAll(async () => {
  await auth.createUser("operator-admin", "Тестовый администратор", "admin", password);
  const admin = (await auth.authenticateAdministrator("operator-admin", password))!;
  await auth.createUser("operator-master", "Тестовый мастер", "master", password, admin);
  await auth.createUser("operator-manager", "Тестовый руководитель", "manager", password, admin);
  for (const role of ["admin", "master", "manager"] as const) users[role] = (await auth.login(`operator-${role}`, password, null))!.token;
}, 15_000);

afterAll(() => {
  auth.close();
  investigations.close();
});

describe("credentials and sessions", () => {
  it("salts every adaptive password hash and verifies only the correct password", async () => {
    const [first, second] = await Promise.all([hashPassword(password), hashPassword(password)]);
    expect(first).toMatch(/^scrypt-v1:[a-f0-9]{32}:[a-f0-9]{128}$/);
    expect(first).not.toBe(second);
    expect(first).not.toContain(password);
    expect(await verifyPassword(password, first)).toBe(true);
    expect(await verifyPassword(`${password}x`, first)).toBe(false);
  });

  it("returns a generic error for unknown or disabled accounts and incorrect passwords", async () => {
    const admin = (await auth.authenticateAdministrator("operator-admin", password))!;
    await auth.createUser("inactive-test", "Отключённый сотрудник", "manager", password, admin);
    const active = (await auth.login("inactive-test", password, null))!;
    auth.disableUser(admin, "inactive-test");
    expect(auth.getSession(active.token)).toBeNull();
    const login = makeAuth().login;
    for (const [username, candidate] of [["missing-account", password], ["operator-master", "wrong"], ["inactive-test", password]]) {
      const result = await login(request("/api/auth/login", { body: { username, password: candidate } }));
      expect(result.status).toBe(401);
      expect(await result.json()).toEqual({ ok: false, error: "invalid_credentials" });
      expect(result.headers.get("Set-Cookie")).toBeNull();
    }
  });

  it("sets an expiring HttpOnly cookie, rotates the browser session, and revokes it on logout", async () => {
    const previous = (await auth.login("operator-master", password, null))!;
    const endpoints = makeAuth();
    const reply = await endpoints.login(request("/api/auth/login", {
      token: previous.token, body: { username: "OPERATOR-MASTER", password },
    }));
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ ok: true });
    const cookie = reply.headers.get("Set-Cookie")!;
    expect(cookie).toMatch(/^shiftlens_demo_session=[a-zA-Z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Expires=/);
    expect(cookie).not.toContain("Secure");
    const token = cookie.split(";")[0].slice("shiftlens_demo_session=".length);
    expect(auth.getSession(previous.token)).toBeNull();
    expect(auth.getSession(token)).toMatchObject({ displayName: "Тестовый мастер", role: "master" });
    const result = endpoints.logout(request("/api/auth/logout", { method: "POST", token }));
    expect(result.headers.get("Set-Cookie")).toContain("Expires=Thu, 01 Jan 1970");
    expect(auth.getSession(token)).toBeNull();
  });

  it("rejects a session exactly at its expiration and API never accepts caller-provided roles", async () => {
    const session = (await auth.login("operator-master", password, null))!;
    const clock = now;
    now = session.expiresAt;
    try {
      expect(auth.getSession(session.token)).toBeNull();
      expect((await protectedGet(request(`/api/stop-investigation?${locator}`, { token: session.token }))).status).toBe(401);
    } finally {
      now = clock;
    }
    expect((await makeAuth().login(request("/api/auth/login", { body: { username: "operator-manager", password, role: "master" } }))).status).toBe(401);
    expect((await protectedPost(request("/api/stop-investigation", { token: users.manager, body: { ...testBody, role: "master" } }))).status).toBe(403);
  });

  it("throttles repeated attempts and caps simultaneous hashing", async () => {
    const limiter = createLoginLimiter(() => now);
    const verify = vi.spyOn(auth, "login").mockResolvedValue(null);
    const login = createAuthHandlers(() => auth, demoScope, limiter).login;
    try {
      for (let i = 0; i < 5; i++) {
        expect((await login(request("/api/auth/login", { body: { username: "Rate-Test", password } }))).status).toBe(401);
      }
      const limited = await login(request("/api/auth/login", { body: { username: "rate-test", password } }));
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
      expect(verify).toHaveBeenCalledTimes(5);
      expect(limiter.take("new-account-1")).toBe(0);
      expect(limiter.take("new-account-2")).toBe(0);
      expect(limiter.take("new-account-3")).toBe(2);
      limiter.release();
      limiter.release();
    } finally {
      verify.mockRestore();
    }
  });

  it("requires HTTPS outside explicit local mode and uses a Secure host-only cookie", async () => {
    const env = { SHIFTLENS_HTTPS_ORIGIN: "https://shiftlens.example", SHIFTLENS_HTTP_DEMO: "1" };
    expect(accessScope(new Headers({ Host: "127.0.0.1:3000" }), {})).toBeNull();
    expect(demoScope(new Headers({ Host: "192.168.0.5:3000" }))).toBeNull();
    expect(accessScope(new Headers({ Host: "shiftlens.example", "X-Forwarded-Proto": "http" }), env)).toBeNull();
    const login = createAuthHandlers(() => auth, (headers) => accessScope(headers, env)).login;
    const result = await login(request("/api/auth/login", { site: "https://shiftlens.example",
      extra: { Host: "shiftlens.example", "X-Forwarded-Proto": "https" }, body: { username: "operator-master", password } }));
    expect(result.status).toBe(200);
    expect(result.headers.get("Set-Cookie")).toMatch(/^__Host-shiftlens_session=.*; Path=\/; HttpOnly; SameSite=Strict; Expires=.*; Secure$/);
  });

  it("requires the configured tunnel proof as well as the public host and HTTPS", () => {
    const token = randomBytes(32).toString("hex");
    const env = { SHIFTLENS_HTTPS_ORIGIN: "https://shiftlens.example", SHIFTLENS_HTTPS_INGRESS_TOKEN: token };
    const headers = new Headers({ Host: "shiftlens.example", "X-Forwarded-Proto": "https" });
    expect(accessScope(headers, env)).toBeNull();
    headers.set("X-ShiftLens-Ingress", "0".repeat(64));
    expect(accessScope(headers, env)).toBeNull();
    headers.set("X-ShiftLens-Ingress", `${token}, ${token}`);
    expect(accessScope(headers, env)).toBeNull();
    headers.set("X-ShiftLens-Ingress", token);
    expect(accessScope(headers, env)).toEqual({ origin: "https://shiftlens.example", secure: true });
    headers.set("X-Forwarded-Proto", "https, https");
    expect(accessScope(headers, env)?.secure).toBe(true);
    headers.set("X-Forwarded-Proto", "http, https");
    expect(accessScope(headers, env)).toBeNull();
    headers.set("X-Forwarded-Proto", "https");
    headers.set("Host", "other.example");
    expect(accessScope(headers, env)).toBeNull();
  });

  it("fails closed on malformed or incomplete ingress configuration", () => {
    const headers = new Headers({ Host: "127.0.0.1:3000" });
    expect(accessScope(headers, { SHIFTLENS_HTTP_DEMO: "1", SHIFTLENS_HTTPS_INGRESS_TOKEN: "" })).toBeNull();
    headers.set("Host", "shiftlens.example");
    headers.set("X-Forwarded-Proto", "https");
    headers.set("X-ShiftLens-Ingress", "a".repeat(64));
    expect(accessScope(headers, { SHIFTLENS_HTTPS_ORIGIN: "https://shiftlens.example", SHIFTLENS_HTTPS_INGRESS_TOKEN: "" })).toBeNull();
  });

  it("invalidates sessions after reset and protects the last enabled admin", async () => {
    const admin = (await auth.authenticateAdministrator("operator-admin", password))!;
    expect(() => auth.disableUser(admin, "operator-admin")).toThrow();
    expect(() => auth.setRole(admin, "operator-admin", "master")).toThrow();
    await expect(auth.createUser("another-admin", "Другой администратор", "admin", password)).rejects.toThrow();
    await auth.createUser("resettable", "Сотрудник", "manager", password, admin);
    const old = (await auth.login("resettable", password, null))!;
    const replacement = randomBytes(24).toString("hex");
    await auth.resetPassword(admin, "resettable", replacement);
    expect(auth.getSession(old.token)).toBeNull();
    expect(await auth.login("resettable", password, null)).toBeNull();
    const updated = (await auth.login("resettable", replacement, null))!;
    auth.setRole(admin, "resettable", "master");
    expect(auth.getSession(updated.token)).toBeNull();
    expect(auth.listUsers(admin).find((user) => user.username === "resettable")).toMatchObject({ role: "master" });
  });
});

describe("server-side authorization", () => {
  it("denies production reads, AI model calls and decision writes before data is accessed", async () => {
    const load = vi.fn(async () => [shift]);
    const provider = { isAvailable: vi.fn(async () => true), complete: vi.fn(async () => "") };
    const ai = createStopAnalysisHandlers(provider, load);
    const inference = protect(() => auth, "analyze", (req, user, scope) => ai.POST(req, user.id, scope.origin), demoScope);
    const health = protect(() => auth, "analyze", ai.GET, demoScope);
    expect((await protectedGet(request(`/api/stop-investigation?${locator}`))).status).toBe(401);
    expect((await protectedSummary(request("/api/investigation-summary?machineId=TPA-01&shiftId=S01"))).status).toBe(401);
    expect((await protectedPost(request("/api/stop-investigation", { body: testBody }))).status).toBe(401);
    expect((await inference(request("/api/stop-analysis", { body: stop.locator }))).status).toBe(401);
    expect((await inference(request("/api/stop-analysis", { token: users.admin, body: stop.locator }))).status).toBe(403);
    expect((await health(request("/api/stop-analysis"))).status).toBe(401);
    expect(load).not.toHaveBeenCalled();
    expect(provider.isAvailable).not.toHaveBeenCalled();
    expect(provider.complete).not.toHaveBeenCalled();
    expect((await health(request("/api/stop-analysis", { token: users.manager }))).status).toBe(200);
  });

  it("limits analysis attempts per authenticated account without exhausting another user's allowance", async () => {
    const time = vi.spyOn(Date, "now");
    const load = vi.fn(async () => []);
    const ai = createStopAnalysisHandlers({ isAvailable: async () => true, complete: async () => "" }, load);
    const inference = protect(() => auth, "analyze", (req, user, scope) => ai.POST(req, user.id, scope.origin), demoScope);
    try {
      for (let i = 0; i < 12; i++) {
        time.mockReturnValue(now + i * 2_000);
        expect((await inference(request("/api/stop-analysis", { token: users.manager, body: stop.locator }))).status).toBe(404);
      }
      time.mockReturnValue(now + 25_000);
      const limited = await inference(request("/api/stop-analysis", { token: users.manager, body: stop.locator }));
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
      expect(load).toHaveBeenCalledTimes(12);
      expect((await inference(request("/api/stop-analysis", { token: users.master, body: stop.locator }))).status).toBe(404);
    } finally {
      time.mockRestore();
    }
  });

  it.each(["manager", "admin"] as const)("permits %s reads and rejects decision writes", async (role) => {
    const token = users[role];
    const read = await protectedGet(request(`/api/stop-investigation?${locator}`, { token }));
    expect(read.status).toBe(200);
    expect(read.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await protectedPost(request("/api/stop-investigation", { token, body: testBody }))).status).toBe(403);
  });

  it("rejects missing, cross-origin and cross-site mutation requests including login/logout", async () => {
    const token = users.master;
    const endpoints = makeAuth();
    expect((await protectedPost(request("/api/stop-investigation", { token, site: null, body: testBody }))).status).toBe(403);
    expect((await protectedPost(request("/api/stop-investigation", { token, site: "https://different.example", body: testBody }))).status).toBe(403);
    expect((await protectedPost(request("/api/stop-investigation", { token, extra: { "Sec-Fetch-Site": "cross-site" }, body: testBody }))).status).toBe(403);
    expect((await endpoints.login(request("/api/auth/login", { site: null, body: { username: "operator-master", password } }))).status).toBe(403);
    expect(endpoints.logout(request("/api/auth/logout", { token, site: "https://different.example", method: "POST" })).status).toBe(403);
    expect(auth.getSession(token)).not.toBeNull();
  });

  it("rejects actor spoofing and keeps quoted markup as text in a real audit entry and its rendering", async () => {
    const token = users.master;
    expect((await protectedPost(request("/api/stop-investigation", { token, body: { ...testBody, actorId: "fake-user" } }))).status).toBe(400);
    expect((await protectedPost(request("/api/stop-investigation", { token, body: { ...testBody, actorLabel: "Придуманное имя" } }))).status).toBe(400);
    expect((await protectedPost(request("/api/stop-investigation", { token, body: { ...testBody, downtime: 0 } }))).status).toBe(400);
    const explanation = "Проверка текста с кавычкой O'Reilly и <b>разметкой</b>.";
    const response = await protectedPost(request("/api/stop-investigation", { token, body: { ...testBody, explanation } }));
    expect(response.status).toBe(200);
    const { snapshot } = await response.json();
    expect(snapshot.history[0]).toMatchObject({ actorId: auth.getSession(token)?.id, actorLabel: "Тестовый мастер", actorRole: "master", explanation });
    const html = renderToStaticMarkup(createElement(DecisionHistory, { snapshot }));
    expect(html).toContain("&lt;b&gt;разметкой&lt;/b&gt;");
    expect(html).not.toContain("<b>разметкой</b>");
    expect((await makeAuth().login(request("/api/auth/login", { body: { username: "test' '", password } }))).status).toBe(401);
    expect(auth.getSession(token)?.role).toBe("master");
  });
});

it("migrates a Phase 3.1 database without reattributing its historical actor or altering category data", () => {
  const directory = mkdtempSync(join(tmpdir(), "shiftlens-auth-migration-"));
  const path = join(directory, "migration.sqlite");
  const original = new DatabaseSync(path);
  original.exec(migrations[0]);
  original.exec("PRAGMA user_version = 1");
  const identity = [stop.locator.machineId, stop.locator.shiftId, stop.locator.stopId, stop.fingerprint] as const;
  original.prepare("INSERT INTO decisions VALUES (?, ?, ?, ?, 'breakdown', NULL, '', NULL, '', 1, '2026-11-01', '2026-11-01')").run(...identity);
  original.prepare(`INSERT INTO decision_events VALUES ('legacy', ?, ?, ?, ?, 'confirmed', NULL, 'breakdown',
    NULL, '', NULL, '', 'demo-shift-supervisor', 'Мастер смены (демо)', 1, '2026-11-01')`).run(...identity);
  original.close();
  const migrated = openInvestigationRepository(path);
  try {
    expect(migrated.snapshot(stop)).toMatchObject({
      decision: { category: "breakdown", revision: 1 },
      history: [{ actorId: "demo-shift-supervisor", actorLabel: "Мастер смены (демо)", actorRole: null }],
    });
    expect(() => databasePath("public/private.sqlite")).toThrow();
  } finally {
    migrated.close();
    unlinkSync(path);
    rmdirSync(directory);
  }
});
