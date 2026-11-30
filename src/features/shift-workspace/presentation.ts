import type { investigateShift, StopEvidence } from "@/domain/investigation";
import type { Interval, MachineState, Shift, SourceTime } from "@/domain/types";

export type ShiftInvestigation = ReturnType<typeof investigateShift> & { readonly shift: Shift };
export type ShiftMetrics = ShiftInvestigation["metrics"];
export type StopListItem = Omit<StopEvidence, "messages" | "notes"> & {
  firstMessage: string | null;
  messageCount: number;
  noteCount: number;
};
export type ShiftViewData = Omit<ShiftInvestigation, "stops"> & { stops: StopListItem[] };

export function stopListItem({ messages, notes, ...interval }: StopEvidence): StopListItem {
  return { ...interval, firstMessage: messages[0]?.message ?? null, messageCount: messages.length, noteCount: notes.length };
}

export const STATE_LABELS: Record<MachineState, string> = {
  RUN: "Работа",
  STOP: "Остановка",
  BREAK: "Перерыв",
  NO_SIGNAL: "Нет сигнала",
};

const numbers = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });
const percentages = new Intl.NumberFormat("ru-RU", { style: "percent", maximumFractionDigits: 1 });
const precisePercentages = new Intl.NumberFormat("ru-RU", {
  style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const dates = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
});

export function countLabel(value: number | null): string {
  return value === null ? "—" : numbers.format(value);
}

export function percentLabel(value: number | null, precision: 1 | 2 = 1): string {
  return value === null ? "—" : (precision === 2 ? precisePercentages : percentages).format(value);
}

export function durationLabel(value: number): string {
  const minutes = Math.floor(value / 60);
  const seconds = value - minutes * 60;
  if (minutes === 0 && seconds > 0) return `${countLabel(seconds)} с`;
  return seconds > 0 ? `${countLabel(minutes)} мин ${countLabel(seconds)} с` : `${countLabel(minutes)} мин`;
}

export function sourceDate(time: SourceTime): string {
  return dates.format(new Date(`${time.source.slice(0, 10)}T00:00:00Z`));
}

export function sourceClock(time: SourceTime, withSeconds = time.source.slice(17, -6) !== "00"): string {
  return withSeconds ? time.source.slice(11, -6) : time.source.slice(11, 16);
}

export function sourceInterval({ start, end }: Interval, withSeconds = false): string {
  const showSeconds = withSeconds || [start, end].some((time) => time.source.slice(17, -6) !== "00");
  return `${sourceClock(start, showSeconds)}–${sourceClock(end, showSeconds)}`;
}

export function sourceZone(time: SourceTime): string {
  return `UTC${time.source.slice(-6)}`;
}
