import { ChevronDown, TriangleAlert } from "lucide-react";
import {
  countLabel, durationLabel, percentLabel, sourceDate, sourceInterval, sourceZone,
} from "./presentation";
import type { ShiftInvestigation, ShiftMetrics } from "./presentation";

export function ShiftOverview({ shift, metrics }: ShiftInvestigation) {
  const gap = metrics.noSignalSeconds > 0;
  const observed = metrics.qualityScope === "observed_cycles_only";
  const partial = gap || observed;

  return (
    <>
      <section id="overview" className="shift-overview" aria-labelledby="shift-heading" tabIndex={-1}>
        <div className="shift-title-row">
          <div className="shift-title">
            <h1 id="shift-heading">Смена {shift.shift_id}</h1>
            <span className="machine-tag">{shift.machine_id}</span>
          </div>
          <div className="signal-coverage" data-warning={metrics.plannedSignalCoverage < 1 || undefined}>
            <span>Покрытие сигнала: <strong>{percentLabel(metrics.plannedSignalCoverage).replace(/\s+/g, "")}</strong></span>
            <span className="coverage-basis">От планового времени</span>
          </div>
        </div>
        <ul className="shift-meta">
          <li><time dateTime={shift.start.source.slice(0, 10)}>{sourceDate(shift.start)}</time></li>
          <li><span className="tabular-nums">{sourceInterval(shift)}</span> <span className="text-subtle">{sourceZone(shift.start)}</span></li>
          <li><span>Изделие</span> <strong>{shift.product}</strong></li>
        </ul>
      </section>
      {partial && (
        <div className="coverage-notice" role="status">
          <TriangleAlert size={17} aria-hidden="true" />
          <div>
            <strong>Неполное покрытие данных</strong>
            <p>
              {gap && <>Без сигнала {durationLabel(metrics.noSignalSeconds)}. </>}
              {observed && <>Выпуск, брак и доля годных приведены по зарегистрированным циклам. </>}
              OEE за смену недоступен.
            </p>
          </div>
        </div>
      )}
      <ProductionKpis metrics={metrics} />
    </>
  );
}

function ProductionKpis({ metrics }: { metrics: ShiftMetrics }) {
  const observed = metrics.qualityScope === "observed_cycles_only";
  const kpis = [
    { title: "План годных изделий", value: metrics.targetGood },
    { title: "Фактический годный выпуск", value: metrics.good, detail: observed ? "По зарегистрированным циклам" : undefined },
    { title: "Недовыпуск", value: metrics.shortfall, problem: (metrics.shortfall ?? 0) > 0, detail: metrics.shortfall === null ? "Нужен выпуск за всю смену" : undefined },
    { title: "Брак", value: metrics.rejected, detail: observed ? "По зарегистрированным циклам" : undefined },
  ];

  return (
    <dl className="surface kpi-grid" aria-label="Показатели выпуска">
      {kpis.map(({ title, value, problem, detail }) => (
        <div key={title} className="kpi-cell">
          <dt>{title}</dt>
          <dd className={`kpi-value ${problem ? "text-loss" : ""}`}>
            {countLabel(value)} {value !== null && <span>шт.</span>}
          </dd>
          {detail && <dd className="kpi-detail">{detail}</dd>}
        </div>
      ))}
    </dl>
  );
}

export function OeeCard({ metrics }: { metrics: ShiftMetrics }) {
  const factors = [
    { label: "Доступность", value: metrics.availability },
    { label: "Производительность", value: metrics.performance },
    { label: "Качество", value: metrics.quality },
  ];

  return (
    <section className="oee-card" aria-labelledby="analytics-heading">
      <div className="panel-body">
        <div className="oee-hero">
          <div>
            <h2 id="analytics-heading" className="panel-title">Эффективность (OEE)</h2>
            {metrics.oee === null && <p className="oee-context">Недоступно за смену</p>}
          </div>
          <strong className="oee-value">{percentLabel(metrics.oee)}</strong>
        </div>
        <dl className="oee-factors">
          {factors.map(({ label, value }) => (
            <div key={label} className="factor">
              <dt className="factor-label">{label}</dt>
              <dd>
                <span className="factor-track" aria-hidden="true">
                  {value !== null && <span style={{ width: `${Math.min(value, 1) * 100}%` }} />}
                </span>
                <span className="factor-value">{percentLabel(value)}</span>
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <details className="oee-details">
        <summary><span>Как рассчитан OEE</span><ChevronDown size={15} /></summary>
        <OeeExplanation metrics={metrics} />
      </details>
    </section>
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
          {percentLabel(metrics.availability)} × {percentLabel(metrics.performance)} × {percentLabel(metrics.quality)} = <strong>{percentLabel(metrics.oee)}</strong>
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
