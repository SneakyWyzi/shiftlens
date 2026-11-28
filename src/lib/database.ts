import { closeSync, existsSync, lstatSync, mkdirSync, openSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../features/downtime-decisions/migrations.ts";

export function databasePath(configured = process.env.SHIFTLENS_DB_PATH) {
  const path = resolve(/* turbopackIgnore: true */ configured || ".runtime/shiftlens.sqlite");
  const publicDirectory = resolve("public");
  const publicPath = existsSync(publicDirectory) ? realpathSync(publicDirectory) : publicDirectory;
  function rejectPublic(candidate: string) {
    const fromPublic = relative(publicPath, candidate);
    if (!fromPublic || (!isAbsolute(fromPublic) && fromPublic.split(/[\\/]/)[0] !== "..")) {
      throw new Error("Database path must be outside public assets");
    }
  }
  rejectPublic(path);
  let parent = dirname(path);
  while (!lstatSync(parent, { throwIfNoEntry: false })) {
    const ancestor = dirname(parent);
    if (ancestor === parent) throw new Error("Database volume is unavailable");
    parent = ancestor;
  }
  rejectPublic(resolve(realpathSync(parent), relative(parent, path)));
  if (lstatSync(path, { throwIfNoEntry: false })) rejectPublic(realpathSync(path));
  return path;
}

export function openDatabase(path: string) {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (!existsSync(path)) {
      // SQLite uses the process umask when opening the file. Create it with owner permissions first.
      try {
        closeSync(openSync(path, "wx", 0o600));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
  }
  const database = new DatabaseSync(path);
  try {
    database.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    migrate(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
