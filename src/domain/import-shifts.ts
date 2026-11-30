import { CsvError, parse } from "csv-parse/sync";
import * as z from "zod";
import { SHIFT_CSV_FILES } from "./csv-contract";
import type { ShiftCsvFile } from "./csv-contract";
import { MACHINE_STATES, QUALITY_SCOPES } from "./types";
import type { Interval, Shift, ShiftDataset, ShiftKey } from "./types";

const text = z.string().refine((value) => value.trim().length > 0, "Пустое поле");
const count = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative());
const positiveCount = count.pipe(z.int().positive());
const positiveSeconds = z.string().regex(/^\d+(?:\.\d+)?$/).transform(Number).pipe(z.number().positive());
const timestamp = z.iso.datetime({ offset: true })
  .refine((value) => /T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?\+05:00$/.test(value), "Ожидается местное время со смещением +05:00")
  .transform((source) => ({ source, epochMs: Date.parse(source) }));

const keyFields = { machine_id: text, shift_id: text };
const intervalFields = { start: timestamp, end: timestamp };

const schemas = {
  "shifts.csv": z.object({
    ...keyFields, ...intervalFields, product: text, planned_seconds: positiveSeconds,
    ideal_cycle_s: positiveSeconds, active_cavities: positiveCount, target_good: count,
  }),
  "planned_breaks.csv": z.object({ ...keyFields, ...intervalFields }),
  "states.csv": z.object({
    ...keyFields, ...intervalFields, record_id: text, state: z.enum(MACHINE_STATES),
  }),
  "messages.csv": z.object({ ...keyFields, record_id: text, time: timestamp, message: text }),
  "notes.csv": z.object({ ...keyFields, ...intervalFields, record_id: text, comment: text }),
  "quality.csv": z.object({
    ...keyFields, scope: z.enum(QUALITY_SCOPES), produced: count, rejected: count,
  }),
  "cycles.csv": z.object({
    ...keyFields, cycle_no: positiveCount, end: timestamp, duration_s: positiveSeconds, produced: count,
  }),
};

export { SHIFT_CSV_FILES } from "./csv-contract";
export type { ShiftCsvFile } from "./csv-contract";
export type ShiftCsvFiles = Readonly<Record<ShiftCsvFile, string>>;
export type ShiftCsvCounts = Record<ShiftCsvFile, number>;

interface ParseOptions {
  strictUpload?: boolean;
  maxRows?: number;
  maxRecordSize?: number;
}

export class ShiftImportError extends Error {
  constructor(
    readonly file: ShiftCsvFile,
    readonly line: number | undefined,
    readonly field: string | undefined,
    readonly detail: string,
  ) {
    const location = [file, line === undefined ? undefined : `строка ${line}`, field].filter(Boolean).join(", ");
    super(`${location}: ${detail}`);
    this.name = "ShiftImportError";
  }
}

interface CsvRow<T> {
  readonly file: ShiftCsvFile;
  readonly line: number;
  readonly value: T;
}

function invalid(row: CsvRow<unknown>, field: string, detail: string): never {
  throw new ShiftImportError(row.file, row.line, field, detail);
}

const uploadRequirements: Record<string, string> = {
  start: "Ожидается действительная дата и время со смещением +05:00",
  end: "Ожидается действительная дата и время со смещением +05:00",
  time: "Ожидается действительная дата и время со смещением +05:00",
  state: "Допустимые состояния — RUN, STOP, BREAK, NO_SIGNAL",
  scope: "Допустимые значения — whole_shift и observed_cycles_only",
  planned_seconds: "Ожидается положительная длительность в секундах",
  ideal_cycle_s: "Ожидается положительная длительность в секундах",
  duration_s: "Ожидается положительная длительность в секундах",
  active_cavities: "Ожидается целое положительное число",
  cycle_no: "Ожидается целое положительное число",
  target_good: "Ожидается целое неотрицательное число",
  produced: "Ожидается целое неотрицательное число",
  rejected: "Ожидается целое неотрицательное число",
};

function readRows<Schema extends z.ZodObject>(
  file: ShiftCsvFile,
  source: string | undefined,
  schema: Schema,
  options: ParseOptions,
  countRow: (file: ShiftCsvFile, line: number) => void,
): CsvRow<z.output<Schema>>[] {
  if (typeof source !== "string") {
    throw new ShiftImportError(file, undefined, undefined, "Файл отсутствует");
  }

  let hasHeader = false;
  type ParsedRow = { record: Record<string, string>; info: { lines: number } };
  let records: ParsedRow[];
  try {
    records = parse<ParsedRow, Record<string, string>>(source, {
      bom: true,
      skip_empty_lines: true,
      info: true,
      max_record_size: options.maxRecordSize,
      on_record(row, context) {
        countRow(file, context.lines);
        return row;
      },
      columns(header: string[]) {
        hasHeader = true;
        if (new Set(header).size !== header.length || header.includes("")) {
          throw new ShiftImportError(file, 1, undefined, "Пустые или повторяющиеся заголовки столбцов");
        }
        for (const field of Object.keys(schema.shape)) {
          if (!header.includes(field)) throw new ShiftImportError(file, 1, field, "Нет обязательного столбца");
        }
        if (options.strictUpload && header.length !== Object.keys(schema.shape).length) {
          throw new ShiftImportError(file, 1, undefined, "Обнаружены столбцы вне контракта");
        }
        return header;
      },
    });
  } catch (error) {
    if (error instanceof CsvError) {
      const line = typeof error.lines === "number" ? error.lines : undefined;
      throw new ShiftImportError(file, line, undefined, `Некорректный CSV (${error.code})`);
    }
    throw error;
  }
  if (!hasHeader) throw new ShiftImportError(file, 1, undefined, "Нет заголовка CSV");

  return records.map(({ record, info }) => {
    const result = schema.safeParse(record);
    if (!result.success) {
      const issue = result.error.issues[0];
      const field = issue.path.map(String).join(".");
      const detail = options.strictUpload ? uploadRequirements[field] ?? "Поле должно содержать непустое значение" : `Некорректное значение (${issue.message})`;
      throw new ShiftImportError(file, info.lines, field, detail);
    }
    const row = { file, line: info.lines, value: result.data };
    if (options.strictUpload) {
      for (const field of ["machine_id", "shift_id", "record_id"]) {
        const id = result.data[field];
        if (typeof id === "string" && (id !== id.trim() || id.length > 192 || /[\u0000-\u001f\u007f]/u.test(id))) {
          invalid(row, field, "Идентификатор до 192 символов, без управляющих символов и пробелов по краям");
        }
      }
    }
    return row;
  });
}

function shiftKey({ machine_id, shift_id }: ShiftKey): string {
  return JSON.stringify([machine_id, shift_id]);
}

function indexUnique<T, Key extends string | number>(rows: readonly CsvRow<T>[], keyOf: (value: T) => Key, field: string) {
  const byKey = new Map<Key, CsvRow<T>>();
  for (const row of rows) {
    const key = keyOf(row.value);
    if (byKey.has(key)) invalid(row, field, "Повторяющийся идентификатор");
    byKey.set(key, row);
  }
  return byKey;
}

function groupByShift<T extends ShiftKey>(rows: readonly CsvRow<T>[], shifts: ReadonlyMap<string, CsvRow<Shift>>) {
  const groups = new Map<string, CsvRow<T>[]>();
  for (const row of rows) {
    const key = shiftKey(row.value);
    if (!shifts.has(key)) invalid(row, "machine_id + shift_id", "Смена для этого станка не найдена");
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

function validateInterval(row: CsvRow<Interval>, shift?: Shift) {
  const { start, end } = row.value;
  if (start.epochMs >= end.epochMs) invalid(row, "end", "Конец интервала должен быть позже начала");
  if (shift && (start.epochMs < shift.start.epochMs || end.epochMs > shift.end.epochMs)) {
    invalid(row, "start + end", "Интервал выходит за пределы смены");
  }
}

function orderedIntervals<T extends Interval>(rows: CsvRow<T>[], shift: Shift): CsvRow<T>[] {
  rows.sort((a, b) => a.value.start.epochMs - b.value.start.epochMs);
  let previousEnd = shift.start.epochMs;
  for (const row of rows) {
    validateInterval(row, shift);
    if (row.value.start.epochMs < previousEnd) invalid(row, "start", "Пересекающиеся интервалы");
    previousEnd = row.value.end.epochMs;
  }
  return rows;
}

export function parseShiftPackage(files: Partial<ShiftCsvFiles>, options: ParseOptions = {}) {
  const counts = Object.fromEntries(SHIFT_CSV_FILES.map((file) => [file, 0])) as ShiftCsvCounts;
  let total = 0;
  function countRow(file: ShiftCsvFile, line: number) {
    counts[file]++;
    total++;
    if (options.maxRows !== undefined && total > options.maxRows) throw new ShiftImportError(file, line, undefined, "Превышен лимит строк пакета");
  }
  const shifts = indexUnique(readRows("shifts.csv", files["shifts.csv"], schemas["shifts.csv"], options, countRow), shiftKey, "machine_id + shift_id");
  if (shifts.size === 0) throw new ShiftImportError("shifts.csv", undefined, undefined, "Нет ни одной смены");

  function readGrouped<File extends ShiftCsvFile>(file: File) {
    return groupByShift(readRows(file, files[file], schemas[file], options, countRow), shifts);
  }

  const breaksByShift = readGrouped("planned_breaks.csv");
  const statesByShift = readGrouped("states.csv");
  const messagesByShift = readGrouped("messages.csv");
  const notesByShift = readGrouped("notes.csv");
  const qualityByShift = readGrouped("quality.csv");
  const cyclesByShift = readGrouped("cycles.csv");

  for (const groups of [statesByShift, messagesByShift, notesByShift]) {
    const seen = new Set<string>();
    for (const rows of groups.values()) {
      for (const row of rows) {
        if (seen.has(row.value.record_id)) invalid(row, "record_id", "Повторяющийся идентификатор");
        seen.add(row.value.record_id);
      }
    }
  }

  const datasets = Array.from(shifts.values(), (shiftRow): ShiftDataset => {
    const shift = shiftRow.value;
    validateInterval(shiftRow);
    const key = shiftKey(shift);
    const plannedBreaks = orderedIntervals(breaksByShift.get(key) ?? [], shift).map((row) => row.value);
    const breakMs = plannedBreaks.reduce((sum, { start, end }) => sum + end.epochMs - start.epochMs, 0);
    if (shift.planned_seconds !== (shift.end.epochMs - shift.start.epochMs - breakMs) / 1000) {
      invalid(shiftRow, "planned_seconds", "Плановое время должно равняться длительности смены за вычетом плановых перерывов");
    }

    const states = orderedIntervals(statesByShift.get(key) ?? [], shift);
    for (const row of states) {
      const { start, end, state } = row.value;
      const overlapMs = plannedBreaks.reduce((sum, plannedBreak) => sum + Math.max(0,
        Math.min(end.epochMs, plannedBreak.end.epochMs) - Math.max(start.epochMs, plannedBreak.start.epochMs),
      ), 0);
      if ((state === "BREAK" && overlapMs !== end.epochMs - start.epochMs)
        || ((state === "RUN" || state === "STOP") && overlapMs > 0)) {
        invalid(row, "state", "Состояние противоречит расписанию перерывов");
      }
    }

    const messages = messagesByShift.get(key) ?? [];
    for (const row of messages) {
      const { time } = row.value;
      if (time.epochMs < shift.start.epochMs || time.epochMs >= shift.end.epochMs) {
        invalid(row, "time", "Сообщение выходит за пределы смены");
      }
    }

    const notes = notesByShift.get(key) ?? [];
    for (const row of notes) validateInterval(row, shift);

    const quality = qualityByShift.get(key) ?? [];
    if (quality.length === 0) throw new ShiftImportError("quality.csv", undefined, undefined, `Нет сводки качества для ${shift.machine_id} / ${shift.shift_id}`);
    if (quality.length > 1) invalid(quality[1], "machine_id + shift_id", "Для смены нужна одна сводка качества");
    if (quality[0].value.rejected > quality[0].value.produced) {
      invalid(quality[0], "rejected", "Брак превышает общий выпуск");
    }

    const cycles = cyclesByShift.get(key) ?? [];
    indexUnique(cycles, (cycle) => cycle.cycle_no, "cycle_no");
    cycles.sort((a, b) => a.value.cycle_no - b.value.cycle_no);
    let previousCycleEnd = shift.start.epochMs;
    let cycleOutput = 0;
    for (const row of cycles) {
      const { end } = row.value;
      // A cycle can finish exactly at the shift's closing boundary.
      if (end.epochMs <= shift.start.epochMs || end.epochMs > shift.end.epochMs) {
        invalid(row, "end", "Окончание цикла выходит за пределы смены");
      }
      if (options.strictUpload && end.epochMs <= previousCycleEnd) invalid(row, "end", "Время окончания должно расти по номеру цикла");
      previousCycleEnd = end.epochMs;
      cycleOutput += row.value.produced;
    }
    if (options.strictUpload) {
      if (cycleOutput > quality[0].value.produced) invalid(quality[0], "produced", "Выпуск по циклам превышает сводку ОТК");
      if (quality[0].value.scope === "observed_cycles_only" && cycleOutput !== quality[0].value.produced) {
        invalid(quality[0], "produced", "Для учтённых циклов выпуск должен совпадать с суммой cycles.csv");
      }
      if (states.length + messages.length + notes.length + plannedBreaks.length > 2000) {
        invalid(shiftRow, "shift_id", "На смену допускается не более 2000 интервалов, сообщений и заметок суммарно");
      }
    }

    return {
      shift,
      plannedBreaks,
      states: states.map((row) => row.value),
      messages: messages.map((row) => row.value).sort((a, b) => a.time.epochMs - b.time.epochMs),
      notes: notes.map((row) => row.value).sort((a, b) => a.start.epochMs - b.start.epochMs),
      quality: quality[0].value,
      cycles: cycles.map((row) => row.value),
    };
  });
  return { datasets, counts };
}

export function importShifts(files: Partial<ShiftCsvFiles>): ShiftDataset[] {
  return parseShiftPackage(files).datasets;
}
