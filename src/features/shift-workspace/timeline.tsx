import { useId, useState } from "react";
import type { TimelineSegment } from "@/domain/investigation";
import type { MachineState } from "@/domain/types";
import { durationLabel, sourceInterval, sourceZone, STATE_LABELS } from "./presentation";
import type { ShiftInvestigation } from "./presentation";

interface TimelineProps {
  investigation: Pick<ShiftInvestigation, "shift" | "metrics" | "timeline">;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

type Track = "overview" | MachineState;
interface IntervalTarget {
  segment: TimelineSegment;
  track: Track;
}

const tickClock = new Intl.DateTimeFormat("ru-RU", {
  hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC",
});
const tickPositions = Array.from({ length: 9 }, (_, index) => index / 8);

export function Timeline({ investigation, selectedId, onSelect }: TimelineProps) {
  // buildTimeline provides states.csv intervals and fills uncovered time with NO_SIGNAL.
  // Lane totals come from calculateMetrics; planned breaks use the planned_breaks.csv schedule.
  const { shift, metrics, timeline } = investigation;
  const [hovered, setHovered] = useState<IntervalTarget | null>(null);
  const [focused, setFocused] = useState<IntervalTarget | null>(null);
  const tooltipId = useId();
  const tooltip = hovered ?? focused;
  const localStart = Date.parse(`${shift.start.source.slice(0, -6)}Z`);
  const shiftMs = shift.end.epochMs - shift.start.epochMs;
  const lanes: { track: Track; label: string; seconds: number }[] = [
    { track: "overview", label: "Обзор", seconds: metrics.shiftSeconds },
    { track: "RUN", label: "Работа", seconds: metrics.runSeconds },
    { track: "STOP", label: "Остановки", seconds: metrics.stopSeconds },
    { track: "BREAK", label: "Плановый перерыв", seconds: metrics.breakSeconds },
  ];
  if (metrics.noSignalSeconds > 0) {
    lanes.push({ track: "NO_SIGNAL", label: "Нет сигнала", seconds: metrics.noSignalSeconds });
  }

  return (
    <section className="surface timeline-card" aria-labelledby="timeline-heading">
      <div className="section-heading">
        <h2 id="timeline-heading" className="panel-title">Хронология смены</h2>
        <span className="technical text-muted">{sourceZone(shift.start)}</span>
      </div>
      <div className="timeline-chart">
        <div className="timeline-row timeline-ruler" aria-hidden="true">
          <span>Состояние</span>
          <div className="timeline-axis">
            {tickPositions.map((position) => (
              <span key={position}>{tickClock.format(localStart + shiftMs * position)}</span>
            ))}
          </div>
          <span>Длительность</span>
        </div>
        {lanes.map(({ track, label, seconds }) => {
          const isOverview = track === "overview";
          return (
            <div key={track} className="timeline-row" data-lane={track} role="group" aria-label={label}>
              <span className="timeline-label">
                {!isOverview && <span className="state-swatch" data-state={track} aria-hidden="true" />}
                {label}
              </span>
              <div className="timeline-track" onMouseLeave={() => setHovered(null)} onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setHovered(null);
                  setFocused(null);
                }
              }}>
                <div className="timeline-gridlines" aria-hidden="true">
                  {tickPositions.map((position) => <span key={position} />)}
                </div>
                {timeline.filter((segment) => isOverview || segment.state === track).map((segment) => {
                  const stopId = segment.state === "STOP" ? segment.recordId : null;
                  const selected = stopId !== null && stopId === selectedId;
                  const active = tooltip?.segment === segment && tooltip.track === track;
                  const start = (segment.start.epochMs - shift.start.epochMs) / shiftMs;
                  const width = segment.durationSeconds * 1000 / shiftMs;
                  const description = `${STATE_LABELS[segment.state]}, ${sourceInterval(segment, true)}, ${durationLabel(segment.durationSeconds)}`;
                  const props = {
                    className: "timeline-segment",
                    style: { left: `${start * 100}%`, width: `${width * 100}%` },
                    "data-state": segment.state,
                    "data-selected": selected || undefined,
                    "aria-current": selected || undefined,
                    "aria-describedby": active ? tooltipId : undefined,
                    onMouseEnter: () => setHovered({ segment, track }),
                    onMouseLeave: () => setHovered(null),
                    onFocus: () => setFocused({ segment, track }),
                    onBlur: () => setFocused(null),
                  };

                  return (
                    <div className="contents" key={segment.start.source}>
                      {stopId !== null ? (
                        <button {...props} type="button" aria-label={`Разобрать: ${description}`} aria-haspopup="dialog"
                          onClick={() => onSelect(stopId)} />
                      ) : (
                        <div {...props} role="img" aria-label={description} tabIndex={isOverview ? 0 : undefined} />
                      )}
                      {active && (
                        <div id={tooltipId} className="timeline-tooltip" role="tooltip"
                          style={{ left: `clamp(var(--tooltip-inset), ${(start + width / 2) * 100}%, calc(100% - var(--tooltip-inset)))` }}>
                          <strong>{STATE_LABELS[segment.state]}</strong>
                          <span>{sourceInterval(segment, true)} · {durationLabel(segment.durationSeconds)}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <span className="timeline-total">{durationLabel(seconds)}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
