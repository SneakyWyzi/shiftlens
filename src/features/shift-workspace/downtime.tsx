import { ChevronRight, FileText, MessageSquareText } from "lucide-react";
import type { StopEvidence } from "@/domain/investigation";
import { CATEGORY_LABELS } from "../downtime-ai/contracts";
import type { DowntimeCategory } from "../downtime-ai/contracts";
import type { aggregateDowntime } from "../downtime-decisions/aggregation";
import { STATUS_LABELS } from "../downtime-decisions/contracts";
import type { StopSummary } from "../downtime-decisions/contracts";
import { countLabel, durationLabel, sourceClock, sourceInterval } from "./presentation";

interface StopLogProps {
  stops: readonly StopEvidence[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  summaryFor: (id: string) => StopSummary | undefined;
}

export function StopLog({ stops, selectedId, onSelect, summaryFor }: StopLogProps) {
  return (
    <section id="stop-log" tabIndex={-1} className="surface stop-log" aria-labelledby="stops-heading">
      <div className="section-heading">
        <h2 id="stops-heading" className="panel-title">Журнал остановок</h2>
        <span className="record-count">Записей: {countLabel(stops.length)}</span>
      </div>
      {stops.length === 0 ? (
        <p className="empty-log">В журнале состояний за эту смену нет зарегистрированных остановок.</p>
      ) : (
        <div className="stop-table-wrap" tabIndex={0} role="region" aria-label="Таблица остановок">
          <table className="stop-table" role="table" aria-labelledby="stops-heading">
            <thead>
              <tr>
                <th scope="col">Начало</th>
                <th scope="col">Конец</th>
                <th scope="col">Длительность</th>
                <th scope="col">Сообщение контроллера</th>
                <th scope="col">Источники</th>
                <th scope="col">Статус</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {stops.map((stop) => (
                <tr key={stop.recordId} role="row" data-selected={selectedId === stop.recordId || undefined} onClick={(event) => {
                  event.currentTarget.querySelector("button")?.focus();
                  onSelect(stop.recordId);
                }}>
                  <td className="stop-time-cell" role="cell">
                    <button type="button" className="stop-open" aria-current={selectedId === stop.recordId || undefined} aria-haspopup="dialog" aria-label={`Разобрать остановку ${sourceInterval(stop)}`}>
                      <span>
                        <time dateTime={stop.start.source}>{sourceClock(stop.start)}</time>
                        <span className="stop-mobile-end">–<time dateTime={stop.end.source}>{sourceClock(stop.end)}</time></span>
                      </span>
                      <span className="stop-mobile-action">Разобрать <ChevronRight size={14} aria-hidden="true" /></span>
                    </button>
                  </td>
                  <td className="stop-end-cell" role="cell"><time className="technical" dateTime={stop.end.source}>{sourceClock(stop.end)}</time></td>
                  <td className="stop-duration-cell" role="cell"><span className="stop-duration">{durationLabel(stop.durationSeconds)}</span></td>
                  <td className="message-cell" role="cell">
                    <ControllerMessage stop={stop} />
                  </td>
                  <td className="stop-evidence-cell" role="cell"><EvidenceAvailability stop={stop} /></td>
                  <td className="stop-status-cell" role="cell"><div className="row-status">
                    <div><InvestigationStatus summary={summaryFor(stop.recordId)} /><StopCategory summary={summaryFor(stop.recordId)} /></div>
                    <ChevronRight size={15} aria-hidden="true" />
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function ControllerMessage({ stop }: { stop: StopEvidence }) {
  return stop.messages.length ? (
    <>
      <span>{stop.messages[0].message}</span>
      {stop.messages.length > 1 && <small>Ещё {countLabel(stop.messages.length - 1)}</small>}
    </>
  ) : <span className="text-subtle">Нет сообщений</span>;
}

export function InvestigationStatus({ summary }: { summary?: StopSummary }) {
  const status = summary?.status ?? "unreviewed";
  return <span className="investigation-status" data-status={status}>{STATUS_LABELS[status]}</span>;
}

export function StopCategory({ summary }: { summary?: StopSummary }) {
  if (summary?.category) return <span className="confirmed-category">{CATEGORY_LABELS[summary.category]}</span>;
  if (summary?.suggestedCategory) return <span className="suggested-category">{CATEGORY_LABELS[summary.suggestedCategory]} · ИИ</span>;
  return null;
}

export function EvidenceAvailability({ stop }: { stop: StopEvidence }) {
  const hasMessages = stop.messages.length > 0;
  const hasNotes = stop.notes.length > 0;
  const label = `${hasMessages ? "Есть сообщения контроллера" : "Нет сообщений контроллера"}, ${hasNotes ? "есть заметки мастера" : "нет заметок мастера"}`;

  return (
    <span className="evidence-availability" role="img" aria-label={label} title={label}>
      <MessageSquareText size={15} data-available={hasMessages} />
      <FileText size={15} data-available={hasNotes} />
      <span>{Number(hasMessages) + Number(hasNotes)}/2</span>
    </span>
  );
}

export function DowntimeBreakdown({ totals }: { totals: ReturnType<typeof aggregateDowntime> }) {
  // aggregateDowntime sums the durations of registered STOP intervals in states.csv.
  // The current confirmed SQLite decision assigns the category; each STOP is counted once.
  return (
    <section className="surface breakdown-card" aria-labelledby="breakdown-heading">
      <div className="section-heading"><h2 id="breakdown-heading" className="panel-title">Потери времени</h2></div>
      <dl className="loss-legend">
        <div><dt>Зарегистрировано</dt><dd className="stop-duration">{durationLabel(totals.registered)}</dd></div>
        <div><dt>Подтверждено</dt><dd>{durationLabel(totals.confirmed)}</dd></div>
        {(Object.keys(CATEGORY_LABELS) as DowntimeCategory[]).map((category) => totals.categories[category] > 0 && (
          <div className="loss-category" key={category}><dt>{CATEGORY_LABELS[category]}</dt><dd>{durationLabel(totals.categories[category])}</dd></div>
        ))}
        <div><dt>Без категории</dt><dd>{durationLabel(totals.unclassified)}</dd></div>
      </dl>
    </section>
  );
}
