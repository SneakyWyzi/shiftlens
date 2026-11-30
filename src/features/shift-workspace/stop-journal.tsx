import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { ShiftKey } from "@/domain/types";
import type { Role } from "../auth/permissions";
import { CATEGORY_LABELS } from "../downtime-ai/contracts";
import { ISSUE_LABELS, STATUS_LABELS } from "../downtime-decisions/contracts";
import { ControllerMessage, EvidenceAvailability, InvestigationStatus, StopCategory } from "./downtime";
import { journalQuery, journalSortLabels, readJournalFilters } from "./journal-data";
import type { JournalFilters, JournalPage, JournalRowData } from "./journal-data";
import { countLabel, durationLabel, sourceClock, sourceDate, sourceInterval } from "./presentation";
import { StopPanel } from "./stop-panel";
import { withContext } from "./workspace-shell";

export function StopJournal({ catalog, journal, filters, role, pending, onFilters, onSummary }: {
  catalog: readonly ShiftKey[];
  journal: JournalPage;
  filters: JournalFilters;
  role: Role;
  pending: boolean;
  onFilters: (filters: JournalFilters | null) => void;
  onSummary: () => void;
}) {
  const [selected, setSelected] = useState<JournalRowData | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    function restoreSearch() {
      clearTimeout(timer.current);
      if (search.current) search.current.value = readJournalFilters(new URLSearchParams(window.location.search)).search;
    }
    window.addEventListener("popstate", restoreSearch);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("popstate", restoreSearch);
    };
  }, []);
  // Totals use every matching STOP, while only this page crosses the server/client boundary.
  const { records, count, seconds, unconfirmed, page, pages } = journal;
  const machines = Array.from(new Set(catalog.map(({ machine_id }) => machine_id))).sort();
  const shiftIds = Array.from(new Set(catalog.filter(({ machine_id }) => !filters.machine || machine_id === filters.machine)
    .map(({ shift_id }) => shift_id))).sort();
  const filtered = Object.entries(filters).some(([key, value]) => key !== "sort" && value);
  function change(next: JournalFilters | null) {
    clearTimeout(timer.current);
    if (next) onFilters({ ...next, search: search.current?.value ?? next.search });
    else {
      if (search.current) search.current.value = "";
      onFilters(null);
    }
  }

  return (
    <>
      <header className="journal-heading"><h1>Журнал остановок</h1></header>
      <section className="surface journal-controls" aria-label="Фильтры и сводка журнала" aria-busy={pending}>
        <div className="journal-filters">
          <label>Станок<select disabled={pending} value={filters.machine} onChange={(event) => change({ ...filters, machine: event.target.value, shift: "" })}>
            <option value="">Все станки</option>
            {machines.map((machine) => <option key={machine}>{machine}</option>)}
          </select></label>
          <label>Смена<select disabled={pending} value={filters.shift} onChange={(event) => change({ ...filters, shift: event.target.value })}>
            <option value="">Все смены</option>
            {shiftIds.map((shift) => <option key={shift}>{shift}</option>)}
          </select></label>
          <label>Категория причины<select disabled={pending} value={filters.category} onChange={(event) => change({ ...filters, category: event.target.value as JournalFilters["category"] })}>
            <option value="">Все категории</option>
            <option value="unclassified">Без категории</option>
            {Object.entries(CATEGORY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>Статус расследования<select disabled={pending} value={filters.status} onChange={(event) => change({ ...filters, status: event.target.value as JournalFilters["status"] })}>
            <option value="">Все статусы</option>
            {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label className="journal-search">Поиск по остановкам<input ref={search} type="search" placeholder="Сообщение, заметка или код" maxLength={192} defaultValue={filters.search}
            onChange={() => { clearTimeout(timer.current); timer.current = setTimeout(() => change(filters), 250); }}
            onKeyDown={(event) => { if (event.key === "Enter") change(filters); }} /></label>
          <button type="button" className="analysis-button journal-reset" disabled={pending || (!filtered && filters.sort === "recent")} onClick={() => change(null)}>Сбросить фильтры</button>
        </div>
        {(filters.from || filters.to || filters.issue) && <p className="journal-linked-scope text-muted">
          {[filters.from && `С ${filters.from}`, filters.to && `по ${filters.to}`, filters.issue && ISSUE_LABELS[filters.issue]].filter(Boolean).join(" · ")}
        </p>}
        <div className="journal-summary">
          <dl aria-label="Итоги по фильтрам" aria-live="polite">
            <div><dt>Остановок</dt><dd>{countLabel(count)}</dd></div>
            <div><dt>Простой</dt><dd>{durationLabel(seconds)}</dd></div>
            <div><dt>Без решения</dt><dd>{countLabel(unconfirmed)}</dd></div>
          </dl>
          <label>Сортировка<select disabled={pending} value={filters.sort} onChange={(event) => change({ ...filters, sort: event.target.value as JournalFilters["sort"] })}>
            {Object.entries(journalSortLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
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
                <JournalRow key={entry.key} entry={entry} active={selected?.key === entry.key} open={() => setSelected(entry)} />
              ))}</tbody>
            </table>
          </div>}
        {pages > 1 && <nav aria-label="Страницы журнала" className="flex flex-wrap items-center justify-end gap-3 border-t border-(--line) px-3 py-2 text-sm">
          <span className="mr-auto text-muted">Страница {countLabel(page)} из {countLabel(pages)}</span>
          {page > 1 && <Link className="analysis-button" prefetch={false} scroll={false} rel="prev"
            href={withContext("/stops", { ...journalQuery(filters), page: String(page - 1) })}>Назад</Link>}
          {page < pages && <Link className="analysis-button" prefetch={false} scroll={false} rel="next"
            href={withContext("/stops", { ...journalQuery(filters), page: String(page + 1) })}>Далее</Link>}
        </nav>}
      </section>
      {selected && <StopPanel key={selected.key} stop={selected.stop} shift={selected.shift} role={role}
        evidenceFingerprint={selected.summary?.fingerprint} onClose={() => setSelected(null)}
        onSummary={onSummary} />}
    </>
  );
}

function JournalRow({ entry: { stop, shift, summary }, active, open }: {
  entry: JournalRowData;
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
