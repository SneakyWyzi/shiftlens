import Link from "next/link";
import type { ReactNode } from "react";
import { ISSUE_LABELS } from "../downtime-decisions/contracts";
import { countLabel, durationLabel, percentLabel, sourceDate } from "../shift-workspace/presentation";
import type { ShiftInvestigation } from "../shift-workspace/presentation";
import { compareMachines, compareShifts, dataLimitations, downtimePareto, investigationCounts, planTotals, productionLoss } from "./calculations";
import { OeeTrend, ParetoChart, signed, Waterfall } from "./charts";
import { analyticsLink, shiftKey } from "./filters";
import type { AnalyticsFilters } from "./filters";
import type { loadAnalyticsFor } from "./load";

const headings = ["Смена", "Станок", "Дата", "OEE", "Доступность", "Производительность", "Качество", "Покрытие"];
const plural = new Intl.PluralRules("ru-RU");
const shiftNouns = { one: "смена", few: "смены", many: "смен", other: "смены", zero: "смен", two: "смены" };
const machineNouns = { one: "станок", few: "станка", many: "станков", other: "станка", zero: "станков", two: "станка" };
const driverNames = { availability: "простой оборудования", performance: "потери скорости", quality: "брак" };

function Panel({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return <section className="surface analytics-panel" aria-labelledby={`${id}-title`} id={id}>
    <header><h2 id={`${id}-title`} className="panel-title">{title}</h2>{note && <p>{note}</p>}</header>
    {children}
  </section>;
}

function Stats({ items }: { items: [string, ReactNode][] }) {
  return <dl className="analytics-stats">{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function Table({ name, columns, rows }: { name: string; columns: string[]; rows: { key: string; cells: ReactNode[] }[] }) {
  return <table className="analytics-table" aria-label={name} role="table">
    <thead><tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
    <tbody role="rowgroup">{rows.map(({ key, cells }) => <tr key={key} role="row">
      {cells.map((cell, index) => index === 0 ? <th role="rowheader" scope="row" key={columns[index]}>{cell}</th>
        : <td key={columns[index]} role="cell"><span className="analytics-mobile-label" aria-hidden="true">{columns[index]}</span><span>{cell}</span></td>)}
    </tr>)}</tbody>
  </table>;
}

function Filters({ filters, all, selected }: { filters: AnalyticsFilters; all: readonly ShiftInvestigation[]; selected: ShiftInvestigation | null }) {
  const machines = [...new Set(all.map(({ shift }) => shift.machine_id))].sort();
  const shifts = [...all].sort((a, b) => a.shift.start.epochMs - b.shift.start.epochMs || shiftKey(a.shift).localeCompare(shiftKey(b.shift)));
  return <form key={JSON.stringify(filters)} method="get" action="/analytics" className="surface analytics-filters" aria-label="Фильтры аналитики">
    <label>Станок<select name="machine" defaultValue={filters.machine}>
      <option value="">Все станки</option>
      {machines.map((machine) => <option key={machine}>{machine}</option>)}
      {filters.machine && !machines.includes(filters.machine) && <option>{filters.machine}</option>}
    </select></label>
    <label>Дата с<input name="from" type="date" defaultValue={filters.from} /></label>
    <label>Дата по<input name="to" type="date" defaultValue={filters.to} /></label>
    <label>Смена для разбора<select name="detail" defaultValue={selected ? shiftKey(selected.shift) : ""}>
      <option value="">Первая смена в выборке</option>
      {shifts.map(({ shift }) => <option key={shiftKey(shift)} value={shiftKey(shift)}>{shift.shift_id} · {shift.machine_id} · {shift.start.source.slice(0, 10)}</option>)}
    </select></label>
    <div className="analytics-filter-actions"><button type="submit" className="analysis-button">Применить</button><Link href="/analytics" prefetch={false}>Сбросить</Link></div>
  </form>;
}

function SelectedShift({ entry }: { entry: ShiftInvestigation }) {
  const { shift, metrics } = entry;
  // productionLoss requires continuous signals and whole-shift OTK counts. With partial data,
  // the coverage panel still shows recorded RUN, STOP and observed quality from calculateMetrics.
  const loss = productionLoss(metrics);
  const limits = dataLimitations(metrics);
  const difference = metrics.planDifference;
  const shortfall = difference === null ? null : -difference;
  const detail = `${shift.shift_id} · ${shift.machine_id} · ${sourceDate(shift.start)}`;
  const reportLink = (format: "csv" | "json") => analyticsLink("/api/shift-report", { machineId: shift.machine_id, shiftId: shift.shift_id, format });
  return <section className="analytics-block" aria-labelledby="selected-shift-title">
    <div className="analytics-section-heading"><div><h2 id="selected-shift-title" className="panel-title">Разбор смены <span className="technical">{detail}</span></h2></div>
      <div className="analytics-shift-actions">
        <a href={analyticsLink("/", { machine: shift.machine_id, shift: shift.shift_id })}>Открыть обзор смены</a>
        <span className="analytics-export" role="group" aria-label="Экспорт отчёта о выбранной смене">
          <span>Экспорт</span>
          <a href={reportLink("csv")} download aria-label="Скачать отчёт в CSV">CSV</a>
          <a href={reportLink("json")} download aria-label="Скачать отчёт в JSON">JSON</a>
        </span>
      </div>
    </div>
    <div className="surface"><Stats items={[
      ["План, шт.", countLabel(metrics.targetGood)],
      [difference !== null ? "Годный выпуск, шт." : "Учтённый годный выпуск, шт.", countLabel(metrics.good)],
      [shortfall !== null && shortfall < 0 ? "Сверх плана, шт." : "Недовыпуск, шт.", shortfall !== null ? <span className={shortfall > 0 ? "text-loss" : undefined}>{countLabel(Math.abs(shortfall))}</span> : "—"],
      ["Выполнение плана", percentLabel(metrics.planFulfillment)],
      ["OEE за смену", percentLabel(metrics.oee)],
    ]} /></div>
    {loss ? <div className="analytics-grid analytics-balance">
      <Panel id="waterfall" title="Производственный баланс" note="От теоретического выпуска до годных изделий">
        <Waterfall loss={loss} />
      </Panel>
      <Panel id="loss-structure" title="Структура потерь"><div className="analytics-loss-total"><strong className="text-loss">{countLabel(loss.totalLoss)}<small> шт.</small></strong><span>Потеря производственного потенциала</span></div>
        <ol className="loss-components">{loss.components.map(({ key, label, amount, share }) => <li key={key}>
          <span>{label}</span><strong>{countLabel(amount)} шт.</strong><span>{percentLabel(share)}</span>
          {share !== null && <div className="loss-meter" aria-hidden="true"><i style={{ width: `${share * 100}%` }} /></div>}
        </li>)}</ol>
        {loss.unusual && <p className="analytics-warning">Отрицательная потеря означает, что фактическое значение превысило расчётную ёмкость. Доли в таком балансе неприменимы.</p>}
        {loss.drivers.length > 0 && <p className="analytics-insight">Наибольший вклад в потери — {loss.drivers.map((key) => driverNames[key]).join(" и ")}.</p>}
        <details className="analytics-calculation"><summary>Как рассчитан баланс</summary><p>Плановое время — {durationLabel(metrics.plannedSeconds)}, работа — {durationLabel(metrics.runSeconds)}, простой — {durationLabel(metrics.stopSeconds)}. Идеальное время на изделие — {countLabel(metrics.idealCycleSeconds)} с ÷ {countLabel(metrics.activeCavities)} = {countLabel(metrics.idealSecondsPerItem)} с.</p>
          <p>{countLabel(loss.theoretical)} {loss.components.map(({ amount }) => amount === 0 ? "−0" : signed(-amount)).join(" ")} = {countLabel(loss.balance)} шт.</p>
          <p>Потенциал работы {countLabel(loss.running)} шт.; валовой выпуск {countLabel(loss.produced)} шт. Разница с целевым выпуском рассчитывается по плану годных изделий.</p></details>
      </Panel>
    </div> : <Panel id="incomplete-shift" title="Ограничения данных смены" note={limits.length ? limits.join(". ") : "Неприменимы параметры производственного баланса."}>
      <Stats items={[["Покрытие сигнала", <span className="text-warning" key="coverage">{percentLabel(metrics.plannedSignalCoverage)}</span>], ["Нет сигнала", durationLabel(metrics.noSignalSeconds)],
        ["Учтённая работа", durationLabel(metrics.runSeconds)], ["Учтённый простой", durationLabel(metrics.stopSeconds)], [difference === null ? "Учтённое качество" : "Качество за смену", percentLabel(metrics.quality)]]} />
      <p className="analytics-warning">Баланс полного производственного потенциала недоступен. {limits.length > 0 && <>OEE и {metrics.noSignalSeconds > 0 && "доступность и "}производительность недоступны. </>}{difference === null && "Итоговое отклонение от плана недоступно. "}Учтённые остановки входят в анализ простоев.</p>
    </Panel>}
  </section>;
}

export function AnalyticsWorkspace({ data, filters }: { data: NonNullable<Awaited<ReturnType<typeof loadAnalyticsFor>>>; filters: AnalyticsFilters }) {
  const { all, shifts, selected, summaries } = data;
  const rows = compareShifts(shifts);
  const machines = compareMachines(shifts);
  // planTotals divides summed good output by summed targets for eligible shifts.
  // Pareto also includes known STOP time in incomplete shifts, using confirmed SQLite categories.
  const plan = planTotals(shifts);
  const pareto = downtimePareto(shifts, summaries);
  const investigations = investigationCounts(shifts, summaries);
  const journal = (query: Record<string, string>) => analyticsLink("/stops", { machine: filters.machine, from: filters.from, to: filters.to, ...query });
  const details = (entry: ShiftInvestigation["shift"]) => analyticsLink("/analytics", { ...filters, detail: shiftKey(entry) });
  return <>
    <header className="analytics-heading"><h1>Аналитика производства</h1></header>
    <Filters all={all} selected={selected} filters={filters} />
    {!selected ? <p className="surface analytics-empty" role="status">Нет смен по выбранным условиям. Измените станок или даты.</p> : <>
      <SelectedShift entry={selected} />
      <div className="analytics-section-heading analytics-scope"><h2 className="panel-title">По выборке смен</h2><span>{countLabel(shifts.length)} {shiftNouns[plural.select(shifts.length)]} · {countLabel(machines.length)} {machineNouns[plural.select(machines.length)]}</span></div>
      <div className="analytics-grid">
        <Panel id="downtime-pareto" title="Парето причин простоя" note="Все учтённые остановки в выборке, включая смены с разрывами сигнала">
          <Stats items={[["Зарегистрировано", durationLabel(pareto.known)], ["Подтверждено", durationLabel(pareto.confirmed)],
            ["Без категории", <a key="unclassified" href={journal({ category: "unclassified" })}>{durationLabel(pareto.unclassified)}</a>], ["Охват классификации", percentLabel(pareto.coverage)]]} />
          {pareto.rows.length > 0 ? <ParetoChart rows={pareto.rows} categoryLink={(category) => journal({ category })} />
            : <p className="analytics-empty">{pareto.known ? "Подтверждённых причин пока нет. Откройте остановки без категории в журнале." : "В выборке нет зарегистрированных остановок."}</p>}
        </Panel>
        <Panel id="investigations" title="Разбор остановок" note="Статусы доказательств основаны на сохранённых анализах">
          <Stats items={[["Всего остановок", countLabel(investigations.total)], ["Есть решение", countLabel(investigations.confirmed)]]} />
          <dl className="analytics-issues">{Object.entries(ISSUE_LABELS).map(([issue, label]) => <div key={issue}><dt><a href={journal({ issue })}>{label}</a></dt><dd>{countLabel(investigations[issue as keyof typeof ISSUE_LABELS])}</dd></div>)}</dl>
          <p className="analytics-muted">Противоречия и недостаток сведений без решения входят в число неразобранных остановок. Для решений учитывается связанный с ними анализ.</p>
        </Panel>
      </div>
      <Panel id="oee-comparison" title="OEE по сменам" note="Хронология по каждому станку. Пропуски отмечены прочерком.">
        <OeeTrend rows={rows} />
        <Table name="Компоненты OEE по сменам" columns={headings} rows={rows.map(({ shift, oee, availability, performance, quality, qualityScope }, index) => ({
          key: shiftKey(shift), cells: [<a key="detail" className="technical" href={details(shift)}>{shift.shift_id}</a>, shift.machine_id, sourceDate(shift.start), percentLabel(oee), percentLabel(availability), percentLabel(performance),
            <span key="quality">{percentLabel(quality)}{qualityScope !== "whole_shift" && <small> · учтённое</small>}</span>, percentLabel(shifts[index].metrics.plannedSignalCoverage)],
        }))} />
      </Panel>
      <Panel id="plan-comparison" title="Выполнение плана" note={`${countLabel(plan.eligible)} ${shiftNouns[plural.select(plan.eligible)]} в расчёте · ${countLabel(plan.excluded)} исключено без итоговой сводки ОТК`}>
        <Stats items={[["План, шт.", countLabel(plan.eligible ? plan.target : null)], ["Годный выпуск, шт.", countLabel(plan.eligible ? plan.good : null)], ["Выполнение", percentLabel(plan.fulfillment)]]} />
        <Table name="Выполнение плана по сменам" columns={["Смена", "Станок", "План, шт.", "Годные, шт.", "Выполнение", "Отклонение, шт."]}
          rows={rows.map(({ shift, plan }) => ({ key: shiftKey(shift), cells: [<a key="detail" className="technical" href={details(shift)}>{shift.shift_id}</a>, shift.machine_id,
            countLabel(plan?.target ?? null), countLabel(plan?.good ?? null), percentLabel(plan?.fulfillment ?? null), plan ? <span key="difference" className={plan.difference < 0 ? "text-loss" : undefined}>{signed(plan.difference)}</span> : "—"] }))} />
      </Panel>
      <Panel id="machine-comparison" title="Сравнение станков" note="Выпуск и время по всем записям. Выполнение плана учитывает смены с итоговой сводкой ОТК.">
        <Table name="Сравнение станков" columns={["Станок", "Смен в расчёте плана / всего", "Работа", "Простой", "Учтённый выпуск, шт.", "Выполнение плана", "Покрытие"]}
          rows={machines.map(({ machine, shifts, run, stop, produced, plan, coverage }) => ({ key: machine, cells: [machine,
            `${countLabel(plan.eligible)} / ${countLabel(shifts)}`, durationLabel(run), durationLabel(stop), countLabel(produced), percentLabel(plan.fulfillment), percentLabel(coverage)] }))} />
      </Panel>
      <Panel id="data-quality" title="Качество данных по сменам" note="Разрывы сигнала исключаются из времени остановок. Прочерк означает, что показатель недоступен.">
        <Table name="Покрытие и ограничения по сменам" columns={["Смена", "Станок", "Покрытие сигнала", "Нет сигнала", "Учтённая работа", "Учтённый простой", "Ограничения"]}
          rows={rows.map(({ shift, limitations }, index) => {
            const metrics = shifts[index].metrics;
            return { key: shiftKey(shift), cells: [<a key="detail" className="technical" href={details(shift)}>{shift.shift_id}</a>, shift.machine_id, percentLabel(metrics.plannedSignalCoverage),
              durationLabel(metrics.noSignalSeconds), durationLabel(metrics.runSeconds), durationLabel(metrics.stopSeconds), limitations.length ? <span key="limits" className="text-warning">{limitations.join(". ")}</span> : "Полный охват"] };
          })} />
      </Panel>
    </>}
  </>;
}
