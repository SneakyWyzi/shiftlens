import { useState } from "react";
import { countLabel, sourceClock, STATE_LABELS } from "../shift-workspace/presentation";
import type { ReplayEvent } from "./events";

const eventLabels: Record<ReplayEvent["type"], string> = {
  SHIFT_STARTED: "Начало смены", CYCLE_COMPLETED: "Цикл", STATE_ENDED: "Конец состояния",
  STATE_STARTED: "Начало состояния", CONTROLLER_MESSAGE: "Контроллер", MASTER_NOTE: "Заметка мастера",
  QUALITY_RECORDED: "ОТК", SHIFT_COMPLETED: "Конец смены",
};

function describe(event: ReplayEvent): string {
  switch (event.type) {
    case "SHIFT_STARTED": return `${event.payload.product} · План годных ${countLabel(event.payload.targetGood)} шт.`;
    case "CYCLE_COMPLETED": return `Цикл №${event.payload.number} · выпуск +${countLabel(event.payload.produced)} шт.`;
    case "STATE_STARTED":
    case "STATE_ENDED": return STATE_LABELS[event.payload.state];
    case "CONTROLLER_MESSAGE":
    case "MASTER_NOTE": return event.payload.text;
    case "QUALITY_RECORDED": return `Выпуск ${countLabel(event.payload.produced)} шт. · брак ${countLabel(event.payload.rejected)} шт.`;
    case "SHIFT_COMPLETED": return "Смена завершилась по журналу";
  }
}

const pageSize = 10;

export function ReplayJournal({ events }: { events: readonly ReplayEvent[] }) {
  const [filter, setFilter] = useState("all");
  const [until, setUntil] = useState<number | null>(null);
  const filtered = filter === "all" ? events : events.filter(({ type }) => type !== "CYCLE_COMPLETED");
  const eligible = until === null ? filtered : filtered.filter(({ sequence }) => sequence <= until);
  const visible = eligible.slice(-pageSize);
  return (
    <section className="surface replay-journal" aria-labelledby="replay-journal-heading">
      <div className="section-heading">
        <h2 id="replay-journal-heading" className="panel-title">Журнал принятых событий</h2>
        <span className="technical">Всего {countLabel(events.length)}</span>
      </div>
      <div className="replay-journal-toolbar">
        <label className="replay-select"><span>События</span>
          <select value={filter} onChange={(event) => { setFilter(event.target.value); setUntil(null); }}>
            <option value="all">Все</option>
            <option value="state">Без циклов</option>
          </select>
        </label>
        <div className="replay-actions">
          <button className="analysis-button" type="button" disabled={eligible.length <= pageSize}
            onClick={() => setUntil(eligible[eligible.length - visible.length - 1].sequence)}>Раньше</button>
          {until !== null && <button className="analysis-button" type="button" onClick={() => {
            const lastIndex = filtered.findIndex(({ sequence }) => sequence === until);
            setUntil(filtered[lastIndex + pageSize + 1] ? filtered[lastIndex + pageSize].sequence : null);
          }}>Позже</button>}
          {until !== null && <button className="analysis-button" type="button" onClick={() => setUntil(null)}>К новым</button>}
        </div>
      </div>
      {visible.length ? <table>
        <thead><tr><th scope="col">Время</th><th scope="col">Событие</th><th scope="col">Источник</th><th scope="col">Запись</th></tr></thead>
        <tbody>{visible.map((event) => (
          <tr key={event.eventId} data-sequence={event.sequence} data-event={event.type}>
            <td className="technical"><time dateTime={event.at.source}>{sourceClock(event.at, true)}</time></td>
            <td>{eventLabels[event.type]}</td>
            <td className="technical" title={event.source.file}>{event.source.id}</td>
            <td>{describe(event)}</td>
          </tr>
        ))}</tbody>
      </table> : <p className="empty-log">События ещё не поступили.</p>}
    </section>
  );
}
