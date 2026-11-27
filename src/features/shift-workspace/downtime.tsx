import { ChevronRight, FileText, ListChecks, MessageSquareText, Timer } from "lucide-react";
import type { StopEvidence } from "@/domain/investigation";
import { countLabel, durationLabel, sourceClock, sourceInterval } from "./presentation";

interface StopLogProps {
  stops: readonly StopEvidence[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function StopLog({ stops, selectedId, onSelect }: StopLogProps) {
  return (
    <section id="stop-log" tabIndex={-1} className="surface stop-log" aria-labelledby="stops-heading">
      <div className="panel-heading panel-body">
        <div className="flex items-center gap-2">
          <ListChecks size={18} className="text-accent" />
          <h2 id="stops-heading" className="panel-title">Журнал остановок</h2>
          <span className="count-badge" aria-label={`Записей: ${stops.length}`}>{countLabel(stops.length)}</span>
        </div>
      </div>
      {stops.length === 0 ? (
        <p className="empty-log">В журнале состояний за эту смену нет зарегистрированных остановок.</p>
      ) : (
        <div className="stop-table-wrap" tabIndex={0} role="region" aria-label="Таблица остановок">
          <table className="stop-table" aria-labelledby="stops-heading">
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
            <tbody>
              {stops.map((stop) => (
                <tr key={stop.recordId} data-selected={selectedId === stop.recordId || undefined} onClick={(event) => {
                  event.currentTarget.querySelector("button")?.focus();
                  onSelect(stop.recordId);
                }}>
                  <td>
                    <button type="button" className="stop-open" aria-current={selectedId === stop.recordId || undefined} aria-haspopup="dialog" aria-label={`Разобрать остановку ${sourceInterval(stop)}`}>
                      <time dateTime={stop.start.source}>{sourceClock(stop.start)}</time>
                    </button>
                  </td>
                  <td className="tabular-nums"><time dateTime={stop.end.source}>{sourceClock(stop.end)}</time></td>
                  <td><span className="stop-duration">{durationLabel(stop.durationSeconds)}</span></td>
                  <td className="message-cell">
                    {stop.messages.length > 0 ? (
                      <>
                        <span>{stop.messages[0].message}</span>
                        {stop.messages.length > 1 && <small>Ещё {countLabel(stop.messages.length - 1)}</small>}
                      </>
                    ) : <span className="text-subtle">Нет сообщений</span>}
                  </td>
                  <td><EvidenceAvailability stop={stop} /></td>
                  <td><span className="row-status"><span>Не разобрана</span><ChevronRight size={15} aria-hidden="true" /></span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function EvidenceAvailability({ stop }: { stop: StopEvidence }) {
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

export function DowntimeBreakdown({ seconds }: { seconds: number }) {
  return (
    <section className="surface breakdown-card" aria-labelledby="breakdown-heading">
      <div className="panel-heading">
        <h2 id="breakdown-heading" className="panel-title">Потери времени</h2>
        <Timer size={19} className="text-accent" />
      </div>
      <p className="loss-value">{durationLabel(seconds)}</p>
      <p className="text-sm text-muted">Зарегистрированные остановки</p>
      <div className="loss-track" data-has-loss={seconds > 0} aria-hidden="true" />
      <dl className="loss-legend">
        <div><dt><span data-loss="unclassified" />Без категории</dt><dd>{durationLabel(seconds)}</dd></div>
        <div><dt><span data-loss="confirmed" />Подтверждено</dt><dd>Нет решений</dd></div>
      </dl>
    </section>
  );
}
