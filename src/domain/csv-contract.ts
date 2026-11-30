export const SHIFT_CSV_FILES = ["shifts.csv", "planned_breaks.csv", "states.csv", "messages.csv", "notes.csv", "quality.csv", "cycles.csv"] as const;
export type ShiftCsvFile = typeof SHIFT_CSV_FILES[number];
