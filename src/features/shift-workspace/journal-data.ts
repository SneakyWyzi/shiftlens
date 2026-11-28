import type { StopEvidence } from "@/domain/investigation";
import type { Shift } from "@/domain/types";
import { CATEGORY_LABELS } from "../downtime-ai/contracts";
import type { DowntimeCategory } from "../downtime-ai/contracts";
import { locateStop, matchesIssue, stopKey } from "../downtime-decisions/contracts";
import type { InvestigationIssue, InvestigationStatus, StopSummary, SummaryIndex } from "../downtime-decisions/contracts";
import type { ShiftInvestigation } from "./presentation";

export interface JournalEntry {
  key: string;
  shift: Shift;
  stop: StopEvidence;
  summary?: StopSummary;
}

export interface JournalFilters {
  machine: string;
  shift: string;
  category: DowntimeCategory | "unclassified" | "";
  status: InvestigationStatus | "";
  search: string;
  sort: "recent" | "oldest" | "longest" | "shortest";
  from?: string;
  to?: string;
  issue?: InvestigationIssue | "";
}

export function journalEntries(shifts: readonly ShiftInvestigation[], summaries: SummaryIndex): JournalEntry[] {
  return shifts.flatMap(({ shift, stops }) => stops.filter((stop) => stop.state === "STOP").map((stop) => {
    const key = stopKey(locateStop(shift, stop.recordId));
    return { key, shift, stop, summary: summaries[key] };
  }));
}

export function filterJournal(entries: readonly JournalEntry[], filters: JournalFilters) {
  const term = filters.search.trim().toLocaleLowerCase("ru");
  const records = entries.filter(({ shift, stop, summary }) => {
    if (filters.machine && shift.machine_id !== filters.machine) return false;
    if (filters.shift && shift.shift_id !== filters.shift) return false;
    const date = shift.start.source.slice(0, 10);
    if ((filters.from && date < filters.from) || (filters.to && date > filters.to)) return false;
    if (filters.issue && !matchesIssue(summary, filters.issue)) return false;
    if (filters.status && (summary?.status ?? "unreviewed") !== filters.status) return false;
    if (filters.category && (summary?.category ?? "unclassified") !== filters.category) return false;
    const fields = [stop.recordId, ...stop.messages.map(({ message }) => message), ...stop.notes.map(({ comment }) => comment)];
    if (summary?.category) fields.push(CATEGORY_LABELS[summary.category]);
    return !term || fields.some((field) => field.toLocaleLowerCase("ru").includes(term));
  }).sort((a, b) => {
    const date = a.stop.start.epochMs - b.stop.start.epochMs;
    const duration = a.stop.durationSeconds - b.stop.durationSeconds;
    if (filters.sort === "oldest") return date || a.key.localeCompare(b.key);
    if (filters.sort === "longest" && duration) return -duration;
    if (filters.sort === "shortest" && duration) return duration;
    return -date || a.key.localeCompare(b.key);
  });
  return {
    records,
    seconds: records.reduce((total, { stop }) => total + Math.round(stop.durationSeconds * 1000), 0) / 1000,
    unconfirmed: records.filter(({ summary }) => !summary?.category).length,
  };
}
