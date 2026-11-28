import type { DatabaseSync } from "node:sqlite";

const migrations = [`
  CREATE TABLE ai_analyses (
    id TEXT PRIMARY KEY,
    machine_id TEXT NOT NULL,
    shift_id TEXT NOT NULL,
    stop_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    model TEXT NOT NULL,
    response TEXT NOT NULL CHECK(json_valid(response)),
    created_at TEXT NOT NULL,
    UNIQUE (id, machine_id, shift_id, stop_id, fingerprint)
  ) STRICT;
  CREATE INDEX analyses_stop ON ai_analyses(machine_id, shift_id, stop_id, created_at);

  CREATE TABLE decisions (
    machine_id TEXT NOT NULL,
    shift_id TEXT NOT NULL,
    stop_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('breakdown', 'changeover', 'material_wait', 'other')),
    analysis_id TEXT,
    explanation TEXT NOT NULL,
    clarification_question TEXT,
    clarification_answer TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (machine_id, shift_id, stop_id, fingerprint),
    FOREIGN KEY (analysis_id, machine_id, shift_id, stop_id, fingerprint)
      REFERENCES ai_analyses(id, machine_id, shift_id, stop_id, fingerprint)
  ) STRICT;

  CREATE TABLE decision_events (
    id TEXT PRIMARY KEY,
    machine_id TEXT NOT NULL,
    shift_id TEXT NOT NULL,
    stop_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK(event_type IN ('confirmed', 'revised')),
    previous_category TEXT CHECK(previous_category IN ('breakdown', 'changeover', 'material_wait', 'other')),
    category TEXT NOT NULL CHECK(category IN ('breakdown', 'changeover', 'material_wait', 'other')),
    analysis_id TEXT,
    explanation TEXT NOT NULL,
    clarification_question TEXT,
    clarification_answer TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    actor_label TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision > 0),
    created_at TEXT NOT NULL,
    UNIQUE (machine_id, shift_id, stop_id, fingerprint, revision),
    FOREIGN KEY (machine_id, shift_id, stop_id, fingerprint)
      REFERENCES decisions(machine_id, shift_id, stop_id, fingerprint),
    FOREIGN KEY (analysis_id, machine_id, shift_id, stop_id, fingerprint)
      REFERENCES ai_analyses(id, machine_id, shift_id, stop_id, fingerprint)
  ) STRICT;
  CREATE INDEX events_stop ON decision_events(machine_id, shift_id, stop_id, created_at);
  CREATE TRIGGER decision_events_no_update BEFORE UPDATE ON decision_events BEGIN
    SELECT RAISE(ABORT, 'audit records are append-only');
  END;
  CREATE TRIGGER decision_events_no_delete BEFORE DELETE ON decision_events BEGIN
    SELECT RAISE(ABORT, 'audit records are append-only');
  END;
`];

export function inTransaction<T>(database: DatabaseSync, write: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = write();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function migrate(database: DatabaseSync) {
  inTransaction(database, () => {
    const version = Number(database.prepare("PRAGMA user_version").get()?.user_version);
    if (!Number.isInteger(version) || version > migrations.length) throw new Error("Unsupported database version");
    for (let index = version; index < migrations.length; index += 1) {
      database.exec(migrations[index]);
      database.exec(`PRAGMA user_version = ${index + 1}`);
    }
  });
}
