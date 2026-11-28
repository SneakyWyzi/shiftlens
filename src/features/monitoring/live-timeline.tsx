import { durationLabel, sourceClock, sourceInterval, STATE_LABELS } from "../shift-workspace/presentation";
import type { SourceTime } from "../../domain/types";
import type { ReplayEvent } from "./events";
import type { LiveInterval, Projection } from "./projection";

export function virtualClock(epoch: number, source: SourceTime, seconds = true) {
  const offset = source.source.match(/([+-])(\d{2}):(\d{2})$/);
  const minutes = offset ? (offset[1] === "-" ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3])) : 0;
  return new Date(epoch + minutes * 60_000).toISOString().slice(11, seconds ? 19 : 16);
}

export function LiveTimeline({ projection, selected, onSelect }: {
  projection: Projection | null;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const start = projection?.start.epochMs ?? 0;
  const span = projection ? projection.end.epochMs - start : 1;
  return (
    <section className="surface replay-timeline" aria-labelledby="replay-timeline-heading">
      <div className="section-heading">
        <h2 id="replay-timeline-heading" className="panel-title">Хронология смены</h2>
        <div className="replay-legend">{(["RUN", "STOP", "BREAK"] as const).map((state) => (
          <span key={state}><i aria-hidden="true" data-state={state} />{STATE_LABELS[state]}</span>
        ))}</div>
      </div>
      {projection ? <div className="elapsed-graph">
        <div className="replay-axis">
          {[0, 1, 2, 3, 4].map((step) => <span key={step}>{virtualClock(start + span * step / 4, projection.start, false)}</span>)}
        </div>
        <div className="elapsed-track" aria-label="Интервалы зарегистрированных состояний">
          {projection.timeline.map((block) => {
            const left = (block.start.epochMs - start) / span * 100;
            const width = Math.max(0, ((block.end?.epochMs ?? projection.virtualMs) - block.start.epochMs) / span) * 100;
            const description = `${STATE_LABELS[block.state]} · ${block.end ? sourceInterval({ start: block.start, end: block.end })
              : `с ${sourceClock(block.start)}, продолжается`}`;
            const style = { left: `${left}%`, width: `${width}%` };
            return block.state === "STOP"
              ? <button key={block.sourceId} type="button" className="elapsed-state" data-state={block.state}
                aria-pressed={selected === block.sourceId} style={style} title={description} aria-label={description}
                onClick={() => onSelect(block.sourceId)} />
              : <span key={block.sourceId} className="elapsed-state" data-state={block.state} style={style} title={description} aria-label={description} />;
          })}
          <span className="elapsed-marker" style={{ left: `${projection.progress * 100}%` }} aria-hidden="true" />
        </div>
      </div> : <p className="empty-log">Интервалы появятся после запуска.</p>}
    </section>
  );
}

export function StopEvidenceView({ stop, virtualMs, events }: {
  stop: LiveInterval;
  virtualMs: number;
  events: readonly ReplayEvent[];
}) {
  const start = stop.start.epochMs;
  const end = stop.end?.epochMs ?? virtualMs;
  const evidence = events.filter((event) => event.type === "CONTROLLER_MESSAGE"
    ? event.at.epochMs >= start && (stop.end ? event.at.epochMs < end : event.at.epochMs <= end)
    : event.type === "MASTER_NOTE" && event.at.epochMs > start && event.payload.observationStart.epochMs < end);
  return <section className="surface replay-evidence" aria-label="Свидетельства остановки">
    <div className="section-heading">
      <h2 className="panel-title">Свидетельства остановки <code>{stop.sourceId}</code></h2>
      <span className="technical">{stop.end ? sourceInterval({ start: stop.start, end: stop.end }) : `С ${sourceClock(stop.start)} · продолжается`}
        {" · "}{durationLabel(Math.floor((end - start) / 1000))}</span>
    </div>
    {evidence.length ? <ul>{evidence.map((event) => (event.type === "CONTROLLER_MESSAGE" || event.type === "MASTER_NOTE") && (
      <li key={event.eventId}><code>{sourceClock(event.at, true)} · {event.source.id}</code>
        <span className="evidence-kind">{event.type === "CONTROLLER_MESSAGE" ? "Контроллер" : "Мастер"}</span>{event.payload.text}</li>
    ))}</ul> : <p className="empty-log">Свидетельства по этой остановке ещё не поступили.</p>}
  </section>;
}
