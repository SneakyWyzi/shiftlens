import {
  CalendarDays, ChevronDown, CircleCheck, CircleHelp, Clock3, Gauge, Package, PackageCheck,
  PackageX, RadioTower, Target, TrendingDown, TriangleAlert,
} from "lucide-react";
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
          <span className={`status-badge ${partial ? "status-warning" : "status-complete"}`}>
            {partial ? <TriangleAlert size={15} /> : <CircleCheck size={15} />}
            {partial ? "Неполные данные" : "Данные полные"}
          </span>
        </div>
        <ul className="shift-meta">
          <li><CalendarDays size={16} /><time dateTime={shift.start.source.slice(0, 10)}>{sourceDate(shift.start)}</time></li>
          <li><Clock3 size={16} /><span className="tabular-nums">{sourceInterval(shift)}</span> <span className="text-subtle">{sourceZone(shift.start)}</span></li>
          <li><Package size={16} /><span><span className="text-subtle">Изделие</span> <strong>{shift.product}</strong></span></li>
        </ul>
      </section>
      {partial && (
        <div className="coverage-notice" role="status">
          <RadioTower size={19} />
          <div>
            <strong>Неполное покрытие данных</strong>
            <p>
              {gap && <>Покрытие сигналом — {percentLabel(metrics.plannedSignalCoverage)} планового времени. Без сигнала {durationLabel(metrics.noSignalSeconds)}. </>}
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
    { title: "План годных изделий", value: metrics.targetGood, icon: Target, tone: "accent", detail: "Сменное задание" },
    { title: "Фактический годный выпуск", value: metrics.good, icon: PackageCheck, tone: "success", detail: observed ? "По зарегистрированным циклам" : "По сводке качества" },
    { title: "Недовыпуск", value: metrics.shortfall, icon: TrendingDown, tone: metrics.shortfall ? "loss" : "neutral", detail: metrics.shortfall === null ? "Нужен выпуск за всю смену" : "Относительно плана" },
    { title: "Брак", value: metrics.rejected, icon: PackageX, tone: "warning", detail: observed ? "По зарегистрированным циклам" : "По сводке качества" },
  ];

  return (
    <section className="kpi-grid" aria-label="Показатели выпуска">
      {kpis.map(({ title, value, icon: Icon, tone, detail }) => (
        <div key={title} className="surface kpi-card">
          <div className="kpi-label"><span className="icon-tile" data-tone={tone}><Icon size={17} /></span><h2>{title}</h2></div>
          <p className={`kpi-value ${tone === "loss" ? "text-loss" : ""}`}>
            {countLabel(value)} {value !== null && <span>шт.</span>}
          </p>
          <p className="kpi-detail">{detail}</p>
        </div>
      ))}
    </section>
  );
}

export function OeeCard({ metrics }: { metrics: ShiftMetrics }) {
  const factors = [
    { label: "Доступность", value: metrics.availability },
    { label: "Производительность", value: metrics.performance },
    { label: "Качество", value: metrics.quality },
  ];

  return (
    <section id="analytics" tabIndex={-1} className="surface oee-card" aria-labelledby="analytics-heading">
      <div className="panel-body">
        <div className="flex items-center justify-between gap-2">
          <h2 id="analytics-heading" className="panel-title">Эффективность (OEE)</h2>
          <Gauge className="text-accent" size={20} />
        </div>
        <div className="oee-hero">
          <span className="oee-value" aria-label={metrics.oee === null ? "OEE за смену недоступен" : undefined}>{percentLabel(metrics.oee)}</span>
          <span className="oee-context">
            {metrics.oee === null ? "Недоступно за смену" : "Общая эффективность оборудования"}
          </span>
        </div>
        <div className="oee-factors">
          {factors.map(({ label, value }) => (
            <div key={label} className="min-w-0">
              <p className="factor-label">{label}</p>
              <p className="factor-value">{percentLabel(value)}</p>
              <div className="factor-track" aria-hidden="true">
                {value !== null && <div style={{ width: `${Math.min(value, 1) * 100}%` }} />}
              </div>
            </div>
          ))}
        </div>
      </div>
      <details className="oee-details">
        <summary><CircleHelp size={16} /><span>Как рассчитан OEE</span><ChevronDown size={16} /></summary>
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
