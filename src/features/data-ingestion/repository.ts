import { randomUUID } from "node:crypto";
import type { Shift, ShiftKey } from "@/domain/types";
import type { ShiftCsvFile } from "@/domain/csv-contract";
import { openDatabase } from "../../lib/database";
import { inTransaction } from "../downtime-decisions/migrations";
import { IMPORT_LIMITS } from "./contracts";
import type { ImportedShiftProvenance, ImportHistory, ImportPreview } from "./contracts";
import { digest, ImportFault, validatePackage } from "./package";
import type { ValidatedPackage } from "./package";

type PackageRow = {
  id: string; author_id: string; author_label: string; source_label: string; content_hash: string;
  schema_version: number; validation_outcome: ImportHistory["outcome"]; byte_count: number; row_count: number;
  created_at: number; expires_at: number; activated_at: number | null;
};
type FileRow = { filename: ShiftCsvFile; byte_count: number; row_count: number };
type ShiftRow = ShiftKey & { product: string; start_at: string; end_at: string };

const identity = ({ machine_id, shift_id }: ShiftKey) => JSON.stringify([machine_id, shift_id]);

export function openImportRepository(path: string, clock = Date.now) {
  const db = openDatabase(path);
  const byId = db.prepare("SELECT * FROM import_packages WHERE id = ?");
  const activeByHash = db.prepare("SELECT id FROM import_packages WHERE content_hash = ? AND activated_at IS NOT NULL");
  const activePackages = db.prepare("SELECT * FROM import_packages WHERE activated_at IS NOT NULL ORDER BY activated_at DESC, id");
  const activeShift = db.prepare("SELECT 1 FROM imported_shifts WHERE machine_id = ? AND shift_id = ?");
  const activeShiftSource = db.prepare(`
    SELECT p.id, p.content_hash, p.schema_version, p.activated_at
    FROM imported_shifts AS s JOIN import_packages AS p ON p.id = s.package_id
    WHERE s.machine_id = ? AND s.shift_id = ? AND p.activated_at IS NOT NULL
  `);
  const filesFor = db.prepare("SELECT filename, byte_count, row_count FROM import_files WHERE package_id = ? ORDER BY filename");
  const originalsFor = db.prepare("SELECT filename, byte_count, row_count, content, sha256 FROM import_files WHERE package_id = ?");
  const shiftsFor = db.prepare("SELECT machine_id, shift_id, start_at, end_at, product FROM imported_shifts WHERE package_id = ? ORDER BY start_at, machine_id, shift_id");
  const currentMaster = db.prepare("SELECT display_name FROM users WHERE id = ? AND enabled = 1 AND role = 'master'");
  const expire = db.prepare("DELETE FROM import_packages WHERE activated_at IS NULL AND expires_at <= ?");
  const samePreview = db.prepare("SELECT * FROM import_packages WHERE author_id = ? AND content_hash = ? AND source_label = ? AND activated_at IS NULL");
  const pending = db.prepare("SELECT COUNT(*) AS total, COUNT(CASE WHEN author_id = ? THEN 1 END) AS owned FROM import_packages WHERE activated_at IS NULL");
  const activeTotals = db.prepare(`SELECT COALESCE(SUM(byte_count), 0) AS bytes, COALESCE(SUM(row_count), 0) AS rows,
    (SELECT COUNT(*) FROM imported_shifts) AS shifts FROM import_packages WHERE activated_at IS NOT NULL`);
  const addPackage = db.prepare(`INSERT INTO import_packages (id, author_id, author_label, source_label, content_hash, schema_version,
    validation_outcome, byte_count, row_count, created_at, expires_at, activated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, NULL)`);
  const addFile = db.prepare("INSERT INTO import_files (package_id, filename, content, sha256, byte_count, row_count) VALUES (?, ?, ?, ?, ?, ?)");
  const addShift = db.prepare("INSERT INTO imported_shifts (machine_id, shift_id, package_id, start_at, end_at, product) VALUES (?, ?, ?, ?, ?, ?)");
  const markActive = db.prepare("UPDATE import_packages SET activated_at = ? WHERE id = ? AND activated_at IS NULL");

  // Only immutable, bounded active packages are cached. Every reader discovers new IDs from SQLite.
  const cache = new Map<string, ValidatedPackage["investigations"]>();

  function listShifts(packageId: string): ShiftRow[] {
    return shiftsFor.all(packageId).map((row) => ({ machine_id: String(row.machine_id), shift_id: String(row.shift_id),
      start_at: String(row.start_at), end_at: String(row.end_at), product: String(row.product) }));
  }

  function requireMaster(actor: string) {
    const user = currentMaster.get(actor);
    if (!user) throw new ImportFault(403, { detail: "Для загрузки и активации нужна роль мастера" });
    return String(user.display_name);
  }

  function detectConflicts(prepared: ValidatedPackage, participant: readonly ShiftKey[]) {
    const reserved = new Set(participant.map(identity));
    return prepared.shifts.map((shift) => ({ ...shift, conflict: reserved.has(identity(shift)) ? "participant" as const
      : activeShift.get(shift.machine_id, shift.shift_id) ? "imported" as const : null }));
  }

  function checkCapacity(prepared: ValidatedPackage) {
    const totals = activeTotals.get()!;
    if (Number(totals.rows) + prepared.rows > IMPORT_LIMITS.registryRows
      || Number(totals.bytes) + prepared.bytes > IMPORT_LIMITS.registryBytes
      || Number(totals.shifts) + prepared.shifts.length > IMPORT_LIMITS.registryShifts) {
      throw new ImportFault(409, { detail: "Достигнут лимит реестра импортированных смен. Обратитесь к администратору хоста." });
    }
  }

  function stage(actor: string, source: string, prepared: ValidatedPackage, participant: readonly ShiftKey[]): ImportPreview {
    return inTransaction(db, () => {
      const author = requireMaster(actor);
      const now = clock();
      expire.run(now);
      const existing = activeByHash.get(prepared.contentHash);
      const shifts = detectConflicts(prepared, participant);
      const preview: ImportPreview = {
        previewId: null, contentHash: prepared.contentHash, expiresAt: null, existingId: existing ? String(existing.id) : null,
        files: prepared.originals.map(({ filename, bytes, rows }) => ({ filename, bytes, rows })),
        shifts, machines: new Set(shifts.map((shift) => shift.machine_id)).size, rows: prepared.rows, source,
      };
      if (existing || shifts.some((shift) => shift.conflict)) return preview;
      checkCapacity(prepared);
      const prior = samePreview.get(actor, prepared.contentHash, source) as PackageRow | undefined;
      if (prior) return { ...preview, previewId: prior.id, expiresAt: prior.expires_at };

      const limits = pending.get(actor)!;
      if (Number(limits.total) >= IMPORT_LIMITS.pending || Number(limits.owned) >= IMPORT_LIMITS.pendingPerAuthor) {
        throw new ImportFault(429, { detail: "Слишком много предпросмотров. Подтвердите готовый пакет или дождитесь истечения срока." });
      }
      const id = randomUUID();
      const expiresAt = now + IMPORT_LIMITS.minutes * 60 * 1000;
      addPackage.run(id, actor, author, source, prepared.contentHash, shifts.some((shift) => shift.warnings.length) ? "warnings" : "valid",
        prepared.bytes, prepared.rows, now, expiresAt);
      for (const file of prepared.originals) addFile.run(id, file.filename, file.content, file.sha256, file.bytes, file.rows);
      return { ...preview, previewId: id, expiresAt };
    });
  }

  function readVerified(row: PackageRow) {
    const files = originalsFor.all(row.id) as (FileRow & { content: Uint8Array; sha256: string })[];
    const corrupt = () => new Error("Import registry integrity check failed");
    if (files.some((file) => digest(file.content) !== file.sha256 || file.byte_count !== file.content.byteLength)) throw corrupt();
    const prepared = validatePackage(files);
    if (prepared.contentHash !== row.content_hash || prepared.bytes !== row.byte_count || prepared.rows !== row.row_count
      || files.some((file) => prepared.originals.find(({ filename }) => filename === file.filename)?.rows !== file.row_count)) throw corrupt();
    return prepared;
  }

  function findPreview(actor: string, id: string, hash: string) {
    const row = byId.get(id) as PackageRow | undefined;
    if (!row || row.author_id !== actor) throw new ImportFault(404, { detail: "Предпросмотр не найден. Загрузите файлы снова." });
    if (row.content_hash !== hash) throw new ImportFault(409, { detail: "Контрольная сумма предпросмотра отличается. Повторите проверку файлов." });
    if (row.activated_at === null && row.expires_at <= clock()) throw new ImportFault(410, { detail: "Срок предпросмотра истёк. Загрузите файлы снова." });
    return row;
  }

  function activate(actor: string, id: string, hash: string, participant: readonly ShiftKey[]) {
    const preview = findPreview(actor, id, hash);
    const prepared = preview.activated_at === null ? readVerified(preview) : null;
    const result = inTransaction(db, () => {
      requireMaster(actor);
      findPreview(actor, id, hash);
      const existing = activeByHash.get(hash);
      if (existing) return { packageId: String(existing.id), alreadyActive: true };
      if (!prepared) throw new Error("Import preview changed unexpectedly");
      if (detectConflicts(prepared, participant).some((shift) => shift.conflict)) {
        throw new ImportFault(409, { detail: "Одна или несколько смен уже зарегистрированы. Ни одна смена этого пакета не добавлена." });
      }
      checkCapacity(prepared);
      for (const { machine_id, shift_id, product, start, end } of prepared.shifts) {
        addShift.run(machine_id, shift_id, id, start.source, end.source, product);
      }
      markActive.run(clock(), id);
      return { packageId: id, alreadyActive: false };
    });
    if (!result.alreadyActive && prepared) cache.set(id, prepared.investigations);
    return result;
  }

  function history(): ImportHistory[] {
    return (activePackages.all() as PackageRow[]).map((row) => ({
      id: row.id, author: row.author_label, source: row.source_label, contentHash: row.content_hash,
      schemaVersion: row.schema_version, outcome: row.validation_outcome, createdAt: row.created_at, activatedAt: row.activated_at!,
      files: (filesFor.all(row.id) as FileRow[]).map((file) => ({ filename: file.filename, bytes: file.byte_count, rows: file.row_count })),
      shifts: listShifts(row.id).map(({ start_at, end_at, ...shift }) => ({ ...shift,
        start: { source: start_at, epochMs: Date.parse(start_at) }, end: { source: end_at, epochMs: Date.parse(end_at) },
      })),
    }));
  }

  function historical() {
    return (activePackages.all() as PackageRow[]).flatMap((row) => {
      const cached = cache.get(row.id);
      if (cached) return cached;
      const prepared = readVerified(row);
      const keys = listShifts(row.id).map(identity).sort();
      if (JSON.stringify(keys) !== JSON.stringify(prepared.shifts.map(identity).sort())) throw new Error("Import registry shift index mismatch");
      cache.set(row.id, prepared.investigations);
      return prepared.investigations;
    });
  }

  function shiftProvenance({ machine_id, shift_id }: ShiftKey): ImportedShiftProvenance | null {
    const row = activeShiftSource.get(machine_id, shift_id) as
      Pick<PackageRow, "id" | "content_hash" | "schema_version"> & { activated_at: number } | undefined;
    return row ? {
      packageId: row.id,
      contentHash: row.content_hash,
      packageSchemaVersion: row.schema_version,
      activatedAt: new Date(row.activated_at).toISOString(),
    } : null;
  }

  return { stage, activate, history, historical, shiftProvenance, close: () => db.close() };
}

export function mergeHistoricalShifts<T extends { shift: Shift }>(participant: readonly T[], imported: readonly T[]) {
  const originals = new Set(participant.map(({ shift }) => identity(shift)));
  return [...participant, ...imported.filter(({ shift }) => !originals.has(identity(shift)))];
}
