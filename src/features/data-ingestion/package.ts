import { createHash } from "node:crypto";
import { SHIFT_CSV_FILES, parseShiftPackage } from "../../domain/import-shifts";
import type { ShiftCsvFile, ShiftCsvFiles } from "../../domain/import-shifts";
import { investigateShift } from "../../domain/investigation";
import { IMPORT_LIMITS } from "./contracts";
import type { ImportIssue, PreviewShift } from "./contracts";

export class ImportFault extends Error {
  constructor(readonly status: number, readonly issue: ImportIssue) {
    super(issue.detail);
  }
}

export function digest(content: Uint8Array) {
  return createHash("sha256").update(content).digest("hex");
}

export function validatePackage(entries: readonly { filename: string; content: Uint8Array }[]) {
  const files = new Map<ShiftCsvFile, Uint8Array>();
  let bytes = 0;
  for (const { filename, content } of entries) {
    if (!SHIFT_CSV_FILES.includes(filename as ShiftCsvFile)) throw new ImportFault(422, { detail: "Обнаружен файл с именем вне списка семи CSV" });
    const key = filename as ShiftCsvFile;
    if (files.has(key)) throw new ImportFault(422, { file: key, detail: "Файл выбран дважды" });
    if (content.byteLength === 0) throw new ImportFault(422, { file: key, detail: "В файле нужен хотя бы заголовок CSV" });
    bytes += content.byteLength;
    if (content.byteLength > IMPORT_LIMITS.fileBytes || bytes > IMPORT_LIMITS.packageBytes) {
      throw new ImportFault(413, { file: key, detail: "Превышен размер файла или всего пакета" });
    }
    files.set(key, content);
  }

  const csv: Partial<ShiftCsvFiles> = {};
  const hash = createHash("sha256");
  const originals = SHIFT_CSV_FILES.map((filename) => {
    const content = files.get(filename);
    if (!content) throw new ImportFault(422, { file: filename, detail: "Файл отсутствует" });
    let decoded;
    try { decoded = new TextDecoder("utf-8", { fatal: true }).decode(content); }
    catch { throw new ImportFault(422, { file: filename, detail: "Сохраните файл в кодировке UTF-8" }); }
    if (decoded.includes("\0")) throw new ImportFault(422, { file: filename, detail: "В CSV обнаружен нулевой символ" });
    // The digest covers exact bytes, independent of client selection order.
    hash.update(`${filename}:${content.byteLength}:`).update(content);
    Object.assign(csv, { [filename]: decoded });
    return { filename, content, bytes: content.byteLength, sha256: digest(content) };
  });
  const { datasets, counts } = parseShiftPackage(csv, { strictUpload: true, maxRows: IMPORT_LIMITS.rows, maxRecordSize: 16 * 1024 });
  if (datasets.length > IMPORT_LIMITS.shifts) throw new ImportFault(422, { file: "shifts.csv", detail: "В пакете допускается до 30 смен" });

  const investigations = datasets.map((dataset) => ({ shift: dataset.shift, ...investigateShift(dataset) }));
  const shifts = investigations.map(({ shift, metrics }, index): PreviewShift => {
    const { machine_id, shift_id, product, start, end } = shift;
    const warnings: string[] = [];
    if (metrics.noSignalSeconds > 0) warnings.push("Есть время без сигнала. Полносменный OEE недоступен.");
    if (metrics.planDifference === null) warnings.push("ОТК охватывает учтённые циклы. Итоговое выполнение плана и недовыпуск недоступны.");
    if (datasets[index].cycles.reduce((sum, cycle) => sum + cycle.produced, 0) < metrics.produced) {
      warnings.push("По циклам учтено меньше изделий, чем в сводке ОТК. Для итогового выпуска используется сводка.");
    }
    return { machine_id, shift_id, product, start, end, warnings, conflict: null,
      oee: metrics.oee, availability: metrics.availability, performance: metrics.performance, quality: metrics.quality, coverage: metrics.plannedSignalCoverage };
  });
  return { contentHash: hash.digest("hex"), bytes, rows: Object.values(counts).reduce((sum, count) => sum + count, 0),
    originals: originals.map((file) => ({ ...file, rows: counts[file.filename] })), shifts, investigations };
}

export type ValidatedPackage = ReturnType<typeof validatePackage>;
