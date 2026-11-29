import { ChevronRight } from "lucide-react";
import { useState } from "react";
import type { Role } from "../auth/permissions";
import { CATEGORY_LABELS } from "../downtime-ai/contracts";
import { ISSUE_LABELS, STATUS_LABELS } from "../downtime-decisions/contracts";
import type { StopSummary, SummaryIndex } from "../downtime-decisions/contracts";
import { ControllerMessage, EvidenceAvailability, InvestigationStatus, StopCategory } from "./downtime";
import { filterJournal, journalEntries } from "./journal-data";
import type { JournalEntry, JournalFilters } from "./journal-data";
import { countLabel, durationLabel, sourceClock, sourceDate, sourceInterval } from "./presentation";
import type { ShiftInvestigation } from "./presentation";
import { StopPanel } from "./stop-panel";

const sortLabels = {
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
    sort: Object.hasOwn(sortLabels, sort) ? sort as JournalFilters["sort"] : "recent",
    ...(Object.hasOwn(ISSUE_LABELS, issue) && { issue: issue as JournalFilters["issue"] }),
    ...(/^\d{4}-\d{2}-\d{2}$/u.test(from) && { from }),
    ...(/^\d{4}-\d{2}-\d{2}$/u.test(to) && { to }),
  };
}

export function StopJournal({ shifts, summaries, filters, role, onFilters, onSummary }: {
  shifts: readonly ShiftInvestigation[];
  summaries: SummaryIndex;
  filters: JournalFilters;
  role: Role;
  onFilters: (filters: JournalFilters | null) => void;
  onSummary: (entryKey: string, summary: StopSummary) => void;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const entries = journalEntries(shifts, summaries);
  const selected = entries.find(({ key }) => key === selectedKey);
  // The journal total sums the durations of the filtered STOP intervals, regardless of classification.
  const { records, seconds, unconfirmed } = filterJournal(entries, filters);
  const machines = Array.from(new Set(shifts.map(({ shift }) => shift.machine_id))).sort();
  const shiftIds = Array.from(new Set(shifts.filter(({ shift }) => !filters.machine || shift.machine_id === filters.machine)
    .map(({ shift }) => shift.shift_id))).sort();
  const filtered = Object.entries(filters).some(([key, value]) => key !== "sort" && value);

  return (
    <>
      <header className="journal-heading"><h1>Журнал остановок</h1></header>
      <section className="surface journal-controls" aria-label="Фильтры и сводка журнала">
        <div className="journal-filters">
          <label>Станок<select value={filters.machine} onChange={(event) => onFilters({ ...filters, machine: event.target.value, shift: "" })}>
            <option value="">Все станки</option>
            {machines.map((machine) => <option key={machine}>{machine}</option>)}
          </select></label>
          <label>Смена<select value={filters.shift} onChange={(event) => onFilters({ ...filters, shift: event.target.value })}>
            <option value="">Все смены</option>
            {shiftIds.map((shift) => <option key={shift}>{shift}</option>)}
          </select></label>
          <label>Категория причины<select value={filters.category} onChange={(event) => onFilters({ ...filters, category: event.target.value as JournalFilters["category"] })}>
            <option value="">Все категории</option>
            <option value="unclassified">Без категории</option>
            {Object.entries(CATEGORY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>Статус расследования<select value={filters.status} onChange={(event) => onFilters({ ...filters, status: event.target.value as JournalFilters["status"] })}>
            <option value="">Все статусы</option>
            {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label className="journal-search">Поиск по остановкам<input type="search" placeholder="Сообщение, заметка или код" maxLength={192} value={filters.search}
            onChange={(event) => onFilters({ ...filters, search: event.target.value })} /></label>
          <button type="button" className="analysis-button journal-reset" disabled={!filtered && filters.sort === "recent"} onClick={() => onFilters(null)}>Сбросить фильтры</button>
        </div>
        {(filters.from || filters.to || filters.issue) && <p className="journal-linked-scope text-muted">
          {[filters.from && `С ${filters.from}`, filters.to && `по ${filters.to}`, filters.issue && ISSUE_LABELS[filters.issue]].filter(Boolean).join(" · ")}
        </p>}
        <div className="journal-summary">
          <dl aria-label="Итоги по фильтрам" aria-live="polite">
            <div><dt>Остановок</dt><dd>{countLabel(records.length)}</dd></div>
            <div><dt>Простой</dt><dd>{durationLabel(seconds)}</dd></div>
            <div><dt>Без решения</dt><dd>{countLabel(unconfirmed)}</dd></div>
          </dl>
          <label>Сортировка<select value={filters.sort} onChange={(event) => onFilters({ ...filters, sort: event.target.value as JournalFilters["sort"] })}>
            {Object.entries(sortLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
        </div>
      </section>
      <section className="surface" aria-label="Зарегистрированные остановки">
        {records.length === 0
          ? <p className="empty-log">{filtered ? "По выбранным фильтрам остановок нет." : "Зарегистрированных остановок нет."}</p>
          : <div className="journal-table-wrap" role="region" aria-label="Таблица журнала остановок" tabIndex={0}>
            <table className="stop-table journal-table" role="table" aria-label="Зарегистрированные остановки">
              <thead>
                <tr>
                  <th scope="col" aria-sort={filters.sort === "recent" ? "descending" : filters.sort === "oldest" ? "ascending" : undefined}>Дата</th>
                  <th scope="col">Станок</th><th scope="col">Смена</th><th scope="col">Начало</th><th scope="col">Конец</th>
                  <th scope="col" aria-sort={filters.sort === "longest" ? "descending" : filters.sort === "shortest" ? "ascending" : undefined}>Длительность</th>
                  <th scope="col">Сообщение контроллера</th><th scope="col">Источники</th><th scope="col">Категория</th><th scope="col">Статус</th>
                </tr>
              </thead>
              <tbody role="rowgroup">{records.map((entry) => (
                <JournalRow key={entry.key} entry={entry} active={selectedKey === entry.key} open={() => setSelectedKey(entry.key)} />
              ))}</tbody>
            </table>
          </div>}
      </section>
      {selected && <StopPanel key={selected.key} stop={selected.stop} shift={selected.shift} role={role}
        evidenceFingerprint={selected.summary?.fingerprint} onClose={() => setSelectedKey(null)}
        onSummary={(summary) => onSummary(selected.key, summary)} />}
    </>
  );
}

function JournalRow({ entry: { stop, shift, summary }, active, open }: {
  entry: JournalEntry;
  active: boolean;
  open: () => void;
}) {
  return (
    <tr role="row" data-selected={active || undefined} onClick={(event) => {
      event.currentTarget.querySelector("button")?.focus();
      open();
    }}>
      <td role="cell" className="journal-date"><time dateTime={stop.start.source}>{sourceDate(stop.start)}</time></td>
      <td role="cell" className="journal-machine technical">{shift.machine_id}</td>
      <td role="cell" className="journal-shift technical">{shift.shift_id}</td>
      <td role="cell" className="journal-time">
        <button type="button" className="stop-open" aria-haspopup="dialog" aria-label={`Разобрать остановку ${stop.recordId}, ${sourceInterval(stop)}`}>
          <span><time dateTime={stop.start.source}>{sourceClock(stop.start)}</time><span className="stop-mobile-end">–{sourceClock(stop.end)}</span></span>
          <span className="stop-mobile-action">Разобрать <ChevronRight size={14} aria-hidden="true" /></span>
        </button>
      </td>
      <td role="cell" className="journal-end technical"><time dateTime={stop.end.source}>{sourceClock(stop.end)}</time></td>
      <td role="cell" className="journal-duration"><span className="stop-duration">{durationLabel(stop.durationSeconds)}</span></td>
      <td role="cell" className="message-cell"><ControllerMessage stop={stop} /></td>
      <td role="cell" className="journal-evidence"><EvidenceAvailability stop={stop} /></td>
      <td role="cell" className="journal-category"><StopCategory summary={summary} />{!summary?.category && !summary?.suggestedCategory && <span className="text-subtle">Без категории</span>}</td>
      <td role="cell" className="journal-status"><InvestigationStatus summary={summary} /></td>
    </tr>
  );
}
