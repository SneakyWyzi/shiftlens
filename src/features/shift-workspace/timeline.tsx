import { Activity, Clock3, RadioTower } from "lucide-react";
import { useId, useState } from "react";
import type { TimelineSegment } from "@/domain/investigation";
import { MACHINE_STATES } from "@/domain/types";
import { durationLabel, sourceInterval, sourceZone, STATE_LABELS } from "./presentation";
import type { ShiftInvestigation } from "./presentation";

interface TimelineProps {
  investigation: ShiftInvestigation;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

const tickClock = new Intl.DateTimeFormat("ru-RU", {
  hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC",
});

export function Timeline({ investigation, selectedId, onSelect }: TimelineProps) {
  const { shift, metrics, timeline } = investigation;
  const [hovered, setHovered] = useState<TimelineSegment | null>(null);
  const [focused, setFocused] = useState<TimelineSegment | null>(null);
  const tooltipId = useId();
  const tooltip = hovered ?? focused;
  const localStart = Date.parse(`${shift.start.source.slice(0, -6)}Z`);
  const ticks = Array.from({ length: 9 }, (_, index) => tickClock.format(
    localStart + metrics.shiftSeconds * 1000 * index / 8,
  ));
  const timeTotals = [
    { state: "RUN", label: "Работа", seconds: metrics.runSeconds },
    { state: "STOP", label: "Остановки", seconds: metrics.stopSeconds },
    { state: "BREAK", label: "Перерыв", seconds: metrics.breakSeconds },
    ...(metrics.noSignalSeconds > 0 ? [{ state: "NO_SIGNAL", label: "Нет сигнала", seconds: metrics.noSignalSeconds }] : []),
  ];

  return (
    <section className="surface timeline-card" aria-labelledby="timeline-heading">
      <div className="panel-body">
        <div className="panel-heading">
          <div className="flex items-center gap-2"><Activity className="text-accent" size={18} /><h2 id="timeline-heading" className="panel-title">Хронология смены</h2></div>
          <span className="inline-flex items-center gap-1.5 text-sm text-muted"><Clock3 size={14} />{sourceZone(shift.start)}</span>
        </div>
        <ul className="timeline-legend" aria-label="Состояния станка">
          {MACHINE_STATES.map((state) => (
            <li key={state}><span className="state-swatch" data-state={state} />{STATE_LABELS[state]}</li>
          ))}
        </ul>
        <div className="timeline-plot">
          {tooltip && (
            <div
              id={tooltipId}
              className="timeline-tooltip"
              role="tooltip"
              style={{ left: `clamp(var(--tooltip-inset), ${((tooltip.start.epochMs - shift.start.epochMs) / 1000 + tooltip.durationSeconds / 2) / metrics.shiftSeconds * 100}%, 100% - var(--tooltip-inset))` }}
            >
              <strong>{STATE_LABELS[tooltip.state]}</strong>
              <span>{sourceInterval(tooltip, true)} · {durationLabel(tooltip.durationSeconds)}</span>
            </div>
          )}
          <div className="timeline-track" onMouseLeave={() => setHovered(null)} onKeyDown={(event) => {
            if (event.key === "Escape") {
              setHovered(null);
              setFocused(null);
            }
          }}>
            {timeline.map((segment) => {
              const stopId = segment.state === "STOP" ? segment.recordId : null;
              const isSelected = stopId !== null && selectedId === stopId;
              const code = <span>{segment.state === "NO_SIGNAL" && <RadioTower size={14} />}{segment.state}</span>;
              const label = `${STATE_LABELS[segment.state]}, ${sourceInterval(segment, true)}, ${durationLabel(segment.durationSeconds)}`;
              const props = {
                className: "timeline-segment",
                style: { width: `${segment.durationSeconds / metrics.shiftSeconds * 100}%` },
                "data-state": segment.state,
                "data-selected": isSelected || undefined,
                "aria-current": isSelected || undefined,
                "aria-label": stopId !== null ? `Разобрать: ${label}` : label,
                "aria-describedby": tooltip === segment ? tooltipId : undefined,
                onMouseEnter: () => setHovered(segment),
                onFocus: () => setFocused(segment),
                onBlur: () => setFocused(null),
              };

              return stopId !== null ? (
                <button key={segment.start.source} {...props} type="button" aria-haspopup="dialog" onClick={() => onSelect(stopId)}>{code}</button>
              ) : (
                <div key={segment.start.source} {...props} tabIndex={0} role="img">{code}</div>
              );
            })}
          </div>
          <div className="timeline-axis" aria-hidden="true">
            {ticks.map((clock, index) => <span key={index}>{clock}</span>)}
          </div>
        </div>
      </div>
      <dl className="timeline-totals">
        {timeTotals.map(({ state, label, seconds }) => (
          <div key={state}><dt><span className="state-swatch" data-state={state} />{label}</dt><dd>{durationLabel(seconds)}</dd></div>
        ))}
      </dl>
    </section>
  );
}
