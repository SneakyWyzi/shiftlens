import { randomUUID } from "node:crypto";
import { closeSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { migrations } from "../features/downtime-decisions/migrations.ts";
import { databasePath } from "./database.ts";

const snapshotName = /^shiftlens-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9-]{36}\.sqlite$/;
const sidecars = ["-wal", "-shm", "-journal"];
const tablesByVersion = [
  ["ai_analyses", "decisions", "decision_events"],
  ["users", "sessions", "security_events"],
  ["import_packages", "import_files", "imported_shifts"],
];

export class BackupError extends Error {}

function sourcePath(path: string) {
  const candidate = databasePath(path);
  if (!lstatSync(candidate, { throwIfNoEntry: false })?.isFile()) throw new BackupError("Source must be an existing SQLite file.");
  return realpathSync(candidate);
}

export function verifySnapshot(path: string) {
  const db = new DatabaseSync(sourcePath(path), { readOnly: true, timeout: 5000 });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== "ok" || db.prepare("PRAGMA foreign_key_check").get()) {
      throw new BackupError("SQLite integrity or foreign-key check failed.");
    }
    const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name));
    if (!Number.isInteger(version) || version < 1 || version > migrations.length
      || tablesByVersion.slice(0, version).flat().some((table) => !tables.has(table))) {
      throw new BackupError("Snapshot does not contain a supported ShiftLens database schema.");
    }
  } finally {
    db.close();
  }
}

function assertEmptyTarget(path: string) {
  if ([path, ...sidecars.map(suffix => path + suffix)].some(file => lstatSync(file, { throwIfNoEntry: false }))) {
    throw new BackupError("Destination database and its sidecars must not exist.");
  }
}

async function writeSnapshot(source: string, destination: string) {
  assertEmptyTarget(destination);
  const partial = join(dirname(destination), `.shiftlens-partial-${randomUUID()}.sqlite`);
  const input = new DatabaseSync(source, { readOnly: true, timeout: 5000 });
  let ownPartial = false;
  try {
    closeSync(openSync(partial, "wx", 0o600));
    ownPartial = true;
    await backup(input, partial);
    // Only the new snapshot changes journal mode. The live WAL stays under SQLite's control.
    const output = new DatabaseSync(partial);
    try {
      if (output.prepare("PRAGMA journal_mode = DELETE").get()?.journal_mode !== "delete") {
        throw new BackupError("Could not finalize a standalone SQLite snapshot.");
      }
    } finally {
      output.close();
    }
    verifySnapshot(partial);
    assertEmptyTarget(destination);
    // A same-directory hard link publishes the verified file and fails if the name already exists.
    linkSync(partial, destination);
  } finally {
    input.close();
    if (ownPartial) {
      for (const file of [partial, ...sidecars.map(suffix => partial + suffix)]) rmSync(file, { force: true });
    }
  }
}

export async function createSnapshot(sourceFile: string, directory: string, keep: number, now = new Date()) {
  if (!Number.isInteger(keep) || keep < 1 || keep > 1000) throw new BackupError("Retention must be an integer from 1 to 1000.");
  const source = sourcePath(sourceFile);
  const target = dirname(databasePath(join(directory, "snapshot.sqlite")));
  mkdirSync(target, { recursive: true, mode: 0o700 });
  const destinationDirectory = realpathSync(target);
  if (!relative(destinationDirectory, dirname(source))) throw new BackupError("Use a separate directory for backups.");
  const timestamp = now.toISOString().replace(/[:.]/g, "-");
  const destination = join(destinationDirectory, `shiftlens-${timestamp}-${randomUUID()}.sqlite`);
  const lock = join(destinationDirectory, ".shiftlens-backup.lock");
  let fd;
  try {
    fd = openSync(lock, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new BackupError("Backup directory is locked by another run or an interrupted backup.");
    throw error;
  }
  try {
    await writeSnapshot(source, destination);
    const older = readdirSync(destinationDirectory, { withFileTypes: true })
      .filter(entry => entry.isFile() && snapshotName.test(entry.name) && entry.name !== basename(destination))
      .map(entry => entry.name).sort().reverse();
    for (const name of older.slice(keep - 1)) rmSync(join(destinationDirectory, name), { force: true });
  } finally {
    closeSync(fd);
    rmSync(lock, { force: true });
  }
  return destination;
}

export async function restoreSnapshot(snapshot: string, target: string) {
  if (!/\.sqlite$/i.test(target)) throw new BackupError("Restore to a new .sqlite file.");
  const destination = databasePath(target);
  await writeSnapshot(sourcePath(snapshot), resolve(destination));
}
