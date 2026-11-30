import { TriangleAlert } from "lucide-react";
import {
  countLabel, durationLabel, percentLabel, sourceDate, sourceInterval, sourceZone,
} from "./presentation";
import type { ShiftInvestigation, ShiftMetrics } from "./presentation";

export function ShiftOverview({ shift, metrics }: Pick<ShiftInvestigation, "shift" | "metrics">) {
  // calculateMetrics uses (RUN + STOP) / planned_seconds for coverage.
  // A NO_SIGNAL interval is unknown time and never contributes to registered downtime.
  const gap = metrics.noSignalSeconds > 0;
  const observed = metrics.qualityScope === "observed_cycles_only";

  return (
    <>
      <section id="overview" className="shift-overview" aria-labelledby="shift-heading" tabIndex={-1}>
        <div className="shift-identification">
          <div className="shift-title">
            <h1 id="shift-heading">Смена {shift.shift_id}</h1>
            <span className="machine-tag">{shift.machine_id}</span>
          </div>
          <ul className="shift-meta">
            <li><time dateTime={shift.start.source.slice(0, 10)}>{sourceDate(shift.start)}</time></li>
            <li><span className="technical">{sourceInterval(shift)}</span><span>{sourceZone(shift.start)}</span></li>
            <li>Изделие <strong>{shift.product}</strong></li>
          </ul>
        </div>
        <div className="signal-coverage" data-warning={metrics.plannedSignalCoverage < 1 || undefined}>
          <span>Покрытие сигнала: <strong>{percentLabel(metrics.plannedSignalCoverage).replace(/\s+/g, "")}</strong></span>
          <span>От планового времени</span>
        </div>
      </section>
      {(gap || observed) && (
        <div className="coverage-notice" role="status">
          <TriangleAlert size={16} aria-hidden="true" />
          <div>
            <strong>Неполные данные смены.</strong>{" "}
            {gap && <>Без сигнала {durationLabel(metrics.noSignalSeconds)}. </>}
            {observed && <>Выпуск, брак и качество указаны по зарегистрированным циклам. </>}
            OEE за смену недоступен.
          </div>
        </div>
      )}
    </>
  );
}

export function ProductionSummary({ metrics }: { metrics: ShiftMetrics }) {
  // calculateMetrics takes the target from shifts.csv and good = produced - rejected from quality.csv.
  // Final shortfall is max(0, target - good), available only with whole-shift quality counts.
  const observed = metrics.qualityScope === "observed_cycles_only";
  const fulfillment = metrics.planFulfillment;

  return (
    <section className="surface production-summary" aria-labelledby="production-heading">
      <div className="section-heading">
        <h2 id="production-heading" className="panel-title">Выполнение плана</h2>
        {metrics.stopSeconds > 0 && <a className="overview-stop-link" href="#stop-log">К остановкам</a>}
      </div>
      <dl className="production-counts">
        <div>
          <dt>{observed ? "Зарегистрированный годный выпуск" : "Фактический годный выпуск"}</dt>
          <dd className="production-value">{countLabel(metrics.good)} <span>шт.</span></dd>
        </div>
        <div>
          <dt>План годных изделий</dt>
          <dd className="production-value">{countLabel(metrics.targetGood)} <span>шт.</span></dd>
        </div>
      </dl>
      <div className="plan-result">
        <div className="plan-progress" aria-hidden="true" data-unavailable={fulfillment === null || undefined}>
          {fulfillment !== null && <span style={{ width: `${Math.min(1, fulfillment) * 100}%` }} />}
        </div>
        <span className="plan-percent" data-unavailable={fulfillment === null || undefined}>
          {fulfillment === null ? "Итог недоступен" : percentLabel(fulfillment)}
        </span>
      </div>
      <dl className="production-losses">
        <div>
          <dt>Недовыпуск</dt>
          <dd className="production-value" data-loss={(metrics.shortfall ?? 0) > 0 || undefined}>
            {countLabel(metrics.shortfall)} {metrics.shortfall !== null && <span>шт.</span>}
          </dd>
          {metrics.shortfall === null && <dd className="metric-note">Нужен итоговый выпуск</dd>}
        </div>
        <div>
          <dt>Простой</dt>
          <dd className="production-value" data-loss={metrics.stopSeconds > 0 || undefined}>{durationLabel(metrics.stopSeconds)}</dd>
          {metrics.noSignalSeconds > 0 && <dd className="metric-note">По журналу</dd>}
        </div>
        <div>
          <dt>Брак</dt>
          <dd className="production-value">{countLabel(metrics.rejected)} <span>шт.</span></dd>
          {observed && <dd className="metric-note">По учтённым циклам</dd>}
        </div>
      </dl>
    </section>
  );
}
