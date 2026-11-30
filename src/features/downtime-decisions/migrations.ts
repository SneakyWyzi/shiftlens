import type { DatabaseSync } from "node:sqlite";

export const migrations = [`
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
 `, `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('master', 'manager', 'admin')),
    enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK(expires_at > created_at)
  ) STRICT;
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE INDEX sessions_expiry ON sessions(expires_at);

  CREATE TABLE security_events (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL CHECK(event_type IN ('login', 'login_rejected', 'logout',
      'user_bootstrapped', 'user_created', 'user_disabled', 'password_reset', 'role_changed')),
    actor_id TEXT REFERENCES users(id),
    target_user_id TEXT REFERENCES users(id),
    created_at TEXT NOT NULL
  ) STRICT;
  ALTER TABLE decision_events ADD COLUMN actor_role TEXT CHECK(actor_role IN ('master', 'manager', 'admin'));
`, `
  CREATE TABLE import_packages (
    id TEXT PRIMARY KEY,
    author_id TEXT NOT NULL REFERENCES users(id),
    author_label TEXT NOT NULL,
    source_label TEXT NOT NULL,
    content_hash TEXT NOT NULL CHECK(length(content_hash) = 64),
    schema_version INTEGER NOT NULL CHECK(schema_version = 1),
    validation_outcome TEXT NOT NULL CHECK(validation_outcome IN ('valid', 'warnings')),
    byte_count INTEGER NOT NULL CHECK(byte_count > 0),
    row_count INTEGER NOT NULL CHECK(row_count > 0),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK(expires_at > created_at),
    activated_at INTEGER CHECK(activated_at >= created_at)
  ) STRICT;
  CREATE UNIQUE INDEX imports_active_hash ON import_packages(content_hash) WHERE activated_at IS NOT NULL;
  CREATE INDEX imports_pending_expiry ON import_packages(expires_at) WHERE activated_at IS NULL;
  CREATE INDEX imports_pending_owner ON import_packages(author_id, content_hash) WHERE activated_at IS NULL;

  CREATE TABLE import_files (
    package_id TEXT NOT NULL REFERENCES import_packages(id) ON DELETE CASCADE,
    filename TEXT NOT NULL CHECK(filename IN ('shifts.csv', 'planned_breaks.csv', 'states.csv', 'messages.csv', 'notes.csv', 'quality.csv', 'cycles.csv')),
    content BLOB NOT NULL,
    sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
    byte_count INTEGER NOT NULL CHECK(byte_count > 0 AND byte_count = length(content)),
    row_count INTEGER NOT NULL CHECK(row_count >= 0),
    PRIMARY KEY(package_id, filename)
  ) STRICT;

  CREATE TABLE imported_shifts (
    machine_id TEXT NOT NULL,
    shift_id TEXT NOT NULL,
    package_id TEXT NOT NULL REFERENCES import_packages(id),
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    product TEXT NOT NULL,
    PRIMARY KEY(machine_id, shift_id)
  ) STRICT;
  CREATE INDEX imported_shifts_package ON imported_shifts(package_id);

  CREATE TRIGGER active_import_no_update BEFORE UPDATE ON import_packages WHEN OLD.activated_at IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'active import is immutable'); END;
  CREATE TRIGGER active_import_no_delete BEFORE DELETE ON import_packages WHEN OLD.activated_at IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'active import is immutable'); END;
  CREATE TRIGGER import_file_no_update BEFORE UPDATE ON import_files
    BEGIN SELECT RAISE(ABORT, 'import file is immutable'); END;
  CREATE TRIGGER active_import_file_no_delete BEFORE DELETE ON import_files
    WHEN EXISTS (SELECT 1 FROM import_packages WHERE id = OLD.package_id AND activated_at IS NOT NULL)
    BEGIN SELECT RAISE(ABORT, 'active import file is immutable'); END;
  CREATE TRIGGER active_import_file_no_insert BEFORE INSERT ON import_files
    WHEN EXISTS (SELECT 1 FROM import_packages WHERE id = NEW.package_id AND activated_at IS NOT NULL)
    BEGIN SELECT RAISE(ABORT, 'active import file is immutable'); END;
  CREATE TRIGGER imported_shift_no_update BEFORE UPDATE ON imported_shifts
    BEGIN SELECT RAISE(ABORT, 'imported shift is immutable'); END;
  CREATE TRIGGER imported_shift_no_delete BEFORE DELETE ON imported_shifts
    BEGIN SELECT RAISE(ABORT, 'imported shift is immutable'); END;
  CREATE TRIGGER imported_shift_no_late_insert BEFORE INSERT ON imported_shifts
    WHEN EXISTS (SELECT 1 FROM import_packages WHERE id = NEW.package_id AND activated_at IS NOT NULL)
    BEGIN SELECT RAISE(ABORT, 'active import shift list is immutable'); END;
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
    if (!Number.isInteger(version) || version < 0 || version > migrations.length) throw new Error("Unsupported database version");
    for (let index = version; index < migrations.length; index += 1) {
      database.exec(migrations[index]);
      database.exec(`PRAGMA user_version = ${index + 1}`);
    }
  });
}
