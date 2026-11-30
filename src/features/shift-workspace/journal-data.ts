import type { StopEvidence } from "@/domain/investigation";
import type { Shift } from "@/domain/types";
import { CATEGORY_LABELS } from "../downtime-ai/contracts";
import type { DowntimeCategory } from "../downtime-ai/contracts";
import { ISSUE_LABELS, locateStop, matchesIssue, STATUS_LABELS, stopKey } from "../downtime-decisions/contracts";
import type { InvestigationIssue, InvestigationStatus, StopSummary, SummaryIndex } from "../downtime-decisions/contracts";
import { stopListItem } from "./presentation";
import type { ShiftInvestigation, StopListItem } from "./presentation";

export interface JournalEntry {
  key: string;
  shift: Shift;
  stop: StopEvidence;
  summary?: StopSummary;
}
export type JournalRowData = Omit<JournalEntry, "stop"> & { stop: StopListItem };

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

export const journalSortLabels = {
  recent: "Сначала новые",
  oldest: "Сначала ранние",
  longest: "Сначала длительные",
  shortest: "Сначала короткие",
} as const;

export function readJournalFilters(params: Pick<URLSearchParams, "get">): JournalFilters {
  const category = params.get("category") ?? "";
  const status = params.get("status") ?? "";
  const sort = params.get("sort") ?? "";
  const issue = params.get("issue") ?? "";
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  return {
    machine: params.get("machine") ?? "",
    shift: params.get("shift") ?? "",
    category: category === "unclassified" || Object.hasOwn(CATEGORY_LABELS, category) ? category as JournalFilters["category"] : "",
    status: Object.hasOwn(STATUS_LABELS, status) ? status as JournalFilters["status"] : "",
    search: (params.get("search") ?? "").slice(0, 192),
    sort: Object.hasOwn(journalSortLabels, sort) ? sort as JournalFilters["sort"] : "recent",
    ...(Object.hasOwn(ISSUE_LABELS, issue) && { issue: issue as JournalFilters["issue"] }),
    ...(/^\d{4}-\d{2}-\d{2}$/u.test(from) && { from }),
    ...(/^\d{4}-\d{2}-\d{2}$/u.test(to) && { to }),
  };
}

export function journalQuery(filters: JournalFilters | null) {
  return filters ? { ...filters, sort: filters.sort === "recent" ? "" : filters.sort } : {};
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
    if (!term) return true;
    const fields = [stop.recordId, ...stop.messages.map(({ message }) => message), ...stop.notes.map(({ comment }) => comment)];
    if (summary?.category) fields.push(CATEGORY_LABELS[summary.category]);
    return fields.some((field) => field.toLocaleLowerCase("ru").includes(term));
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

const PAGE_SIZE = 50;
export function paginateJournal(entries: readonly JournalEntry[], filters: JournalFilters, requestedPage: string | null) {
  const { records, seconds, unconfirmed } = filterJournal(entries, filters);
  const count = records.length;
  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const page = requestedPage && /^[1-9]\d{0,8}$/u.test(requestedPage) ? Math.min(pages, Number(requestedPage)) : 1;
  const offset = (page - 1) * PAGE_SIZE;
  const pageRecords: JournalRowData[] = records.slice(offset, offset + PAGE_SIZE).map((entry) => ({
    ...entry, stop: stopListItem(entry.stop),
  }));
  return { records: pageRecords, count, seconds, unconfirmed, page, pages };
}

export type JournalPage = ReturnType<typeof paginateJournal>;
