import { ChevronDown } from "lucide-react";
import { countLabel, durationLabel, percentLabel } from "./presentation";
import type { ShiftMetrics } from "./presentation";

export function OeeCard({ metrics }: { metrics: ShiftMetrics }) {
  // calculateOeeFactors multiplies availability, performance and quality for OEE.
  // Availability uses RUN / planned_seconds; performance uses produced × ideal seconds per item / RUN.
  // Quality is (produced - rejected) / produced from quality.csv, even for observed-only counts.
  const gauges = [
    { label: "OEE", value: metrics.oee, context: "Произведение трёх факторов" },
    { label: "Доступность", value: metrics.availability, context: `${durationLabel(metrics.runSeconds)} из ${durationLabel(metrics.plannedSeconds)}` },
    { label: "Производительность", value: metrics.performance, context: "Идеальное время выпуска / время работы" },
    { label: "Качество", value: metrics.quality, context: metrics.qualityScope === "observed_cycles_only"
      ? "По учтённым циклам"
      : `${countLabel(metrics.good)} из ${countLabel(metrics.produced)} шт.` },
  ];

  return (
    <section id="analytics" className="surface efficiency-panel" aria-labelledby="analytics-heading" tabIndex={-1}>
      <div className="section-heading"><h2 id="analytics-heading" className="panel-title">Эффективность оборудования</h2></div>
      <ul className="gauge-grid" aria-label="OEE и его компоненты">
        {gauges.map((gauge, index) => <Gauge key={gauge.label} {...gauge} primary={index === 0} />)}
      </ul>
      <details className="oee-details">
        <summary><span>Как рассчитан OEE</span><ChevronDown size={14} /></summary>
        <OeeExplanation metrics={metrics} />
      </details>
    </section>
  );
}

function Gauge({ label, value, context, primary }: { label: string; value: number | null; context: string; primary: boolean }) {
  const scale = value !== null && value > 1 + Number.EPSILON ? Math.ceil(value * 10) / 10 : 1;
  const valueLabel = percentLabel(value);
  const valueText = value === null ? valueLabel : valueLabel.slice(0, -1);
  // Reserve space inside the stroke for extended values and the smaller percent sign.
  const labelSize = value === null ? undefined : {
    fontSize: `min(var(--gauge-value-size), ${74 / (valueText.trimEnd().length * 0.58 + 0.75)}cqi)`,
  };

  return (
    <li className="gauge" data-primary={primary || undefined} data-unavailable={value === null || undefined}>
      <h3>{label}</h3>
      <div className="gauge-dial">
        <svg viewBox="0 0 72 72" aria-hidden="true" focusable="false">
          <circle className="gauge-track" cx="36" cy="36" r="32" />
          {value !== null && value > 0 && (
            <circle className="gauge-fill" cx="36" cy="36" r="32" pathLength="1"
              strokeDasharray={`${Math.min(value / scale, 1)} 1`} transform="rotate(-90 36 36)" />
          )}
        </svg>
        <p className="gauge-value" style={labelSize} aria-hidden={value === null || undefined}>
          {valueText}{value !== null && <span>%</span>}
        </p>
      </div>
      <p className="gauge-context">{value === null ? "Недоступно за смену" : context}</p>
      {scale > 1 && <p className="gauge-scale">Шкала до {percentLabel(scale)}</p>}
    </li>
  );
}

function OeeExplanation({ metrics }: { metrics: ShiftMetrics }) {
  const inputs = [
    ["Длительность смены", durationLabel(metrics.shiftSeconds)],
    ["Плановое время", durationLabel(metrics.plannedSeconds)],
    ["Плановый перерыв", durationLabel(metrics.breakSeconds)],
    ["Зарегистрированная работа", durationLabel(metrics.runSeconds)],
    ["Идеальный цикл", `${countLabel(metrics.idealCycleSeconds)} с`],
    ["Активные гнёзда", countLabel(metrics.activeCavities)],
    ["Идеальное время на изделие", metrics.idealSecondsPerItem === null ? "—" : `${countLabel(metrics.idealSecondsPerItem)} с`],
    ["Теоретический максимум", metrics.theoreticalMaximum === null ? "—" : `${countLabel(metrics.theoreticalMaximum)} шт.`],
    [metrics.qualityScope === "whole_shift" ? "Общий выпуск" : "Выпуск по циклам", `${countLabel(metrics.produced)} шт.`],
  ];

  return (
    <div className="calculation">
      {metrics.oee !== null && (
        <p className="calculation-result">
          {percentLabel(metrics.availability, 2)} × {percentLabel(metrics.performance, 2)} × {percentLabel(metrics.quality, 2)} = <strong>{percentLabel(metrics.oee, 2)}</strong>
        </p>
      )}
      <dl className="calculation-inputs">
        {inputs.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <ul className="formula-list">
        <li>Доступность = время работы / плановое время.</li>
        <li>Производительность = выпуск × идеальное время на изделие / время работы.</li>
        <li>Качество = годные изделия / общий выпуск.</li>
      </ul>
      <p>Плановое время уже учитывает перерыв. Теоретический максимум равен плановому времени, делённому на идеальное время на изделие.</p>
    </div>
  );
}
