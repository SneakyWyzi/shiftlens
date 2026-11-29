import { CATEGORY_LABELS } from "../downtime-ai/contracts";
import { countLabel, durationLabel, percentLabel } from "../shift-workspace/presentation";
import type { compareShifts, downtimePareto, productionLoss } from "./calculations";
import { shiftKey } from "./filters";

export function signed(value: number) {
  return `${value < 0 ? "−" : value > 0 ? "+" : ""}${countLabel(Math.abs(value))}`;
}

export function Waterfall({ loss }: { loss: NonNullable<ReturnType<typeof productionLoss>> }) {
  // productionLoss divides planned and RUN seconds by ideal seconds per item for the two potentials.
  // The bars show successive differences between those potentials, total output and good output.
  // The reference line is the separate good-output target from shifts.csv.
  const points = [0, loss.theoretical, loss.running, loss.produced, loss.good];
  const bars = [
    { label: "Теоретический выпуск", shortLabel: "Потенциал", start: 0, end: loss.theoretical },
    { label: "Потери от простоев", start: loss.theoretical, end: loss.running },
    { label: "Потери скорости", start: loss.running, end: loss.produced },
    { label: "Брак", start: loss.produced, end: loss.good },
    { label: "Годные изделия", start: 0, end: loss.good },
  ];
  const target = loss.target > 0 ? loss.target : null;
  const min = Math.min(...points);
  const max = Math.max(...points, target ?? 0);
  const distance = max - min || 1;
  const y = (value: number) => 12 + (max - value) / distance * 126;
  const step = 200;
  const ticks = [max, min + (max - min) / 2, min].filter((value, index, values) => values.indexOf(value) === index);
  return <figure className="loss-chart">
    <div className="analytics-chart-key"><span>Количество, шт.</span>{target !== null && <span><i className="plan-key" />План · {countLabel(target)}</span>}</div>
    <div className="waterfall-plot">
      <div className="waterfall-axis" aria-hidden="true">{ticks.map((value) => <span key={value} style={{ top: `${y(value) / 1.5}%` }}>{countLabel(value)}</span>)}</div>
      <svg viewBox="0 0 1000 150" preserveAspectRatio="none" role="img" aria-label="Баланс выпуска от теоретического до годного с учётом трёх видов потерь">
        {ticks.map((value) => <line key={value} className="plot-grid" x1="0" x2="1000" y1={y(value)} y2={y(value)} />)}
        {bars.map(({ label, start, end }, index) => {
          const x = index * step + 41;
          const yStart = y(start);
          const yEnd = y(end);
          return <g key={label}>
            {index < bars.length - 1 && <line className="plot-connector" x1={x + 118} x2={x + step} y1={yEnd} y2={yEnd} />}
            {start === end ? <line className="plot-connector" x1={x} x2={x + 118} y1={yStart} y2={yStart} />
              : <rect className={index === 0 || index === 4 ? "plot-total" : end > start ? "plot-gain" : "plot-loss"}
                x={x} y={Math.min(yStart, yEnd)} width="118" height={Math.abs(yStart - yEnd)} />}
          </g>;
        })}
        {target !== null && <line className="plot-target" x1="0" x2="1000" y1={y(target)} y2={y(target)} />}
      </svg>
    </div>
    <ol className="waterfall-labels">
      {bars.map(({ label, shortLabel, start, end }, index) => <li key={label}>
        <strong>{index === 0 || index === 4 ? countLabel(end) : signed(end - start)}</strong>
        {shortLabel ? <><span className="waterfall-label-full">{label}</span><span className="waterfall-label-short">{shortLabel}</span></> : <span>{label}</span>}
      </li>)}
    </ol>
    <figcaption>Потери от простоев и скорости выражены в эквивалентных изделиях. Брак — фактическое количество изделий по данным ОТК.</figcaption>
  </figure>;
}

export function OeeTrend({ rows }: { rows: ReturnType<typeof compareShifts> }) {
  // compareShifts uses the domain OEE for each shift. A missing value is a gap in the series.
  const machines = [...new Set(rows.map(({ shift }) => shift.machine_id))];
  const maximum = Math.max(1, ...rows.map(({ oee }) => oee ?? 0));
  return <div className="trend-grid">{machines.map((machine) => {
    const series = rows.filter(({ shift }) => shift.machine_id === machine);
    return <section key={machine} className="trend-series" aria-label={`OEE ${machine} в порядке смен`}>
      <h3 className="technical">{machine}</h3>
      <ol>{series.map(({ shift, oee }) => <li key={shiftKey(shift)}>
        <span className="technical">{shift.shift_id}</span>
        <span className="trend-track" data-missing={oee === null || undefined} aria-hidden="true">
          {oee !== null && <i style={{ width: `${100 * oee / maximum}%` }} />}
        </span>
        <strong>{oee === null ? <span aria-label="OEE недоступна">—</span> : percentLabel(oee)}</strong>
      </li>)}</ol>
    </section>;
  })}</div>;
}

export function ParetoChart({ rows, categoryLink }: { rows: ReturnType<typeof downtimePareto>["rows"]; categoryLink: (category: string) => string }) {
  // downtimePareto calculates cumulative share within confirmed downtime. Coverage uses all STOP time.
  const max = rows[0].seconds;
  return <figure className="pareto-chart">
    <div className="analytics-chart-key"><span>Длительность</span><span>Накопленная доля</span></div>
    <ol>{rows.map(({ category, seconds, cumulative }) => <li key={category}>
      <a href={categoryLink(category)}>{CATEGORY_LABELS[category]}</a>
      <div className="pareto-bar" aria-hidden="true"><i style={{ width: `${seconds / max * 100}%` }} /></div>
      <strong>{durationLabel(seconds)}</strong>
      <span className="pareto-cumulative">{percentLabel(cumulative)}</span>
    </li>)}</ol>
    <figcaption>Накопленная доля рассчитана по причинам, подтверждённым мастером.</figcaption>
  </figure>;
}
