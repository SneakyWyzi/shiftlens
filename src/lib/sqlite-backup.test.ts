import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openAuthRepository } from "../features/auth/repository";
import { migrations } from "../features/downtime-decisions/migrations";
import { openDatabase } from "./database";
import { createSnapshot, restoreSnapshot, verifySnapshot } from "./sqlite-backup";

let directory: string;
let live: string;
let snapshots: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "shiftlens-backup-"));
  live = join(directory, "source.sqlite");
  snapshots = join(directory, "copies");
});

afterEach(() => {
  // This directory is the exact, private path returned by mkdtemp for this test.
  rmSync(directory, { recursive: true, force: true });
});

describe("SQLite recovery", () => {
  it("copies committed WAL rows and restores authentication and investigation history into a new database", async () => {
    const writer = openDatabase(live);
    const accounts = openAuthRepository(live);
    const password = randomBytes(24).toString("hex");
    try {
      const user = await accounts.createUser("restore-admin", "Recovery test", "admin", password);
      const session = (await accounts.login("restore-admin", password, null))!;
      writer.exec(`
        INSERT INTO ai_analyses (id, machine_id, shift_id, stop_id, fingerprint, model, response, created_at)
          VALUES ('analysis', 'TPA-01', 'S01', 'S01-D0', 'fixture', 'test', '{}', '2026-11-01');
        INSERT INTO decisions VALUES ('TPA-01','S01','S01-D0','fixture','breakdown','analysis','fixture',NULL,'',1,'2026-11-01','2026-11-01');
      `);
      writer.prepare(`INSERT INTO decision_events VALUES ('audit','TPA-01','S01','S01-D0','fixture','confirmed',NULL,
        'breakdown','analysis','fixture',NULL,'',?,'Recovery test',1,'2026-11-01','admin')`).run(user.id);
      expect(statSync(`${live}-wal`).size).toBeGreaterThan(0);
      writer.exec(`BEGIN IMMEDIATE;
        INSERT INTO ai_analyses (id, machine_id, shift_id, stop_id, fingerprint, model, response, created_at)
          VALUES ('uncommitted', 'TPA-01', 'S01', 'S01-D0', 'fixture', 'test', '{}', '2026-11-01');`);
      const snapshot = await createSnapshot(live, snapshots, 3);
      writer.exec("ROLLBACK");
      expect(verifySnapshot(snapshot)).toBeUndefined();
      expect(existsSync(`${snapshot}-wal`)).toBe(false);
      expect(writer.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");

      const restoredPath = join(directory, "restored.sqlite");
      await restoreSnapshot(snapshot, restoredPath);
      const restoredDb = new DatabaseSync(restoredPath, { readOnly: true });
      try {
        expect(restoredDb.prepare("PRAGMA user_version").get()?.user_version).toBe(migrations.length);
        expect(restoredDb.prepare("SELECT category, revision FROM decision_events").get()).toMatchObject({ category: "breakdown", revision: 1 });
        expect(restoredDb.prepare("SELECT COUNT(*) AS total FROM sessions").get()?.total).toBe(1);
        expect(restoredDb.prepare("SELECT COUNT(*) AS total FROM security_events").get()?.total).toBe(2);
        expect(restoredDb.prepare("SELECT id FROM ai_analyses").all()).toEqual([{ id: "analysis" }]);
      } finally { restoredDb.close(); }
      const restored = openAuthRepository(restoredPath);
      try {
        expect((await restored.authenticateAdministrator("restore-admin", password))?.id).toBe(user.id);
        expect(restored.getSession(session.token)?.id).toBe(user.id);
      }
      finally { restored.close(); }
    } finally {
      accounts.close();
      writer.close();
    }
  });

  it("enforces scoped retention without deleting unrelated files", async () => {
    openDatabase(live).close();
    const oldest = await createSnapshot(live, snapshots, 2, new Date("2026-11-01T01:00:00Z"));
    const unrelated = join(snapshots, "other.sqlite");
    writeFileSync(unrelated, "do not delete");
    const second = await createSnapshot(live, snapshots, 2, new Date("2026-11-01T02:00:00Z"));
    const newest = await createSnapshot(live, snapshots, 2, new Date("2026-11-01T03:00:00Z"));
    expect([oldest, second, newest, unrelated].map(existsSync)).toEqual([false, true, true, true]);
    expect(readdirSync(snapshots)).toHaveLength(3);
  });

  it("refuses an existing restore target, orphan sidecars, and a concurrent backup", async () => {
    openDatabase(live).close();
    const snapshot = await createSnapshot(live, snapshots, 2);
    const orphan = join(directory, "orphan.sqlite");
    writeFileSync(`${orphan}-wal`, "keep sidecar");
    await expect(restoreSnapshot(snapshot, live)).rejects.toThrow(/must not exist/);
    await expect(restoreSnapshot(snapshot, orphan)).rejects.toThrow(/must not exist/);
    expect(existsSync(orphan)).toBe(false);
    writeFileSync(join(snapshots, ".shiftlens-backup.lock"), "");
    await expect(createSnapshot(live, snapshots, 2)).rejects.toThrow(/locked/);
    expect(verifySnapshot(live)).toBeUndefined();
    expect(verifySnapshot(snapshot)).toBeUndefined();
  });

  it("does not publish a restore with invalid foreign keys or a backup of a corrupt database", async () => {
    const corrupt = join(directory, "corrupt.sqlite");
    writeFileSync(corrupt, "not a database");
    await expect(createSnapshot(corrupt, snapshots, 1)).rejects.toThrow();
    expect(readdirSync(snapshots)).toEqual([]);

    const broken = new DatabaseSync(live, { enableForeignKeyConstraints: false });
    try {
      broken.exec("CREATE TABLE parent (id INTEGER PRIMARY KEY); CREATE TABLE child (parent INTEGER REFERENCES parent(id)); INSERT INTO child VALUES (1);");
    } finally { broken.close(); }
    const target = join(directory, "invalid-restore.sqlite");
    await expect(restoreSnapshot(live, target)).rejects.toThrow(/integrity or foreign-key/);
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(directory).some(name => name.startsWith(".shiftlens-partial"))).toBe(false);
  });
});
