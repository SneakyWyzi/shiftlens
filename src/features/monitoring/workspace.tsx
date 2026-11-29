"use client";

import { useState } from "react";
import type { UserIdentity } from "../auth/permissions";
import { can } from "../auth/permissions";
import { WorkspaceShell } from "../shift-workspace/workspace-shell";
import { countLabel, durationLabel, percentLabel, sourceInterval } from "../shift-workspace/presentation";
import { DEFAULT_SPEED, SPEEDS } from "./contracts";
import type { Playback, ReplaySpeed } from "./contracts";
import { ReplayJournal } from "./journal";
import { LiveTimeline, StopEvidenceView, virtualClock } from "./live-timeline";
import { MachinePanel } from "./machine";
import { ReplaySeek } from "./replay-seek";
import type { Projection } from "./projection";
import { METRIC_LABELS } from "./reconcile";
import type { MetricKey, Reconciliation } from "./reconcile";
import { useMonitoring } from "./use-monitoring";

const playbackLabels: Record<Playback, string> = {
  IDLE: "Ожидает запуска", PLAYING: "Воспроизводится", PAUSED: "Пауза", COMPLETED: "Завершено", ERROR: "Ошибка воспроизведения",
};
const liveKeys = ["produced", "good", "runSeconds", "stopSeconds", "availability", "performance", "quality", "oee"] as const;
const rates: readonly MetricKey[] = ["availability", "performance", "quality", "oee"];

function metricValue(key: MetricKey, value: number | null) {
  if (value === null) return "—";
  if (rates.includes(key)) return percentLabel(value);
  if (key.endsWith("Seconds")) return durationLabel(Math.floor(value));
  return `${countLabel(value)} шт.`;
}

export function MonitoringWorkspace({ user }: { user: Pick<UserIdentity, "displayName" | "role"> }) {
  const { frame, connected, requesting, error, control, reconnect } = useMonitoring();
  const [preferredSpeed, setPreferredSpeed] = useState(DEFAULT_SPEED);
  const [stopSelection, setStopSelection] = useState<{ runId: string | null; revision: number; sourceId: string } | null>(null);
  const canOperate = can(user.role, "controlReplay") && frame?.canControl;
  const projection = frame?.projection ?? null;
  const playback = frame?.playback ?? "IDLE";
  const runId = frame?.runId ?? null;
  const revision = frame?.revision ?? 0;
  const reconciled = Boolean(frame?.reconciliation);
  const speed = playback === "IDLE" ? preferredSpeed : frame?.speed ?? DEFAULT_SPEED;
  const disabled = requesting || !connected || !canOperate;
  const selectedStop = stopSelection?.runId === runId && stopSelection.revision === revision
    ? projection?.timeline.find(({ sourceId }) => sourceId === stopSelection.sourceId)
    : undefined;
  const stop = selectedStop ?? projection?.timeline.find(({ state, end }) => state === "STOP" && end === null);
  const events = frame?.events ?? [];

  return (
    <WorkspaceShell user={user} view="monitoring">
      <section className="replay-heading" aria-labelledby="replay-title">
        <div>
          <h1 id="replay-title">Мониторинг оборудования</h1>
          <p><span className="technical">{projection?.machineId ?? "TPA-01"}</span><span>Эмуляция · {projection?.shiftId ?? "S01"}</span></p>
        </div>
        <div className="replay-clock" data-playback={playback}>
          <span>{playbackLabels[playback]}</span>
          <strong>{projection ? virtualClock(projection.virtualMs, projection.start) : "—"}</strong>
          <span>Время смены · UTC+05:00</span>
        </div>
      </section>
      <section className="surface replay-controls" aria-label="Управление воспроизведением">
        <div className="replay-actions">
          {can(user.role, "controlReplay") ? <>
            {playback === "IDLE" && <button type="button" className="decision-submit" disabled={disabled}
              onClick={() => void control({ action: "start", runId: null, speed })}>Запустить</button>}
            {playback === "PLAYING" && runId && <button type="button" className="analysis-button" disabled={disabled}
              onClick={() => void control({ action: "pause", runId })}>Пауза</button>}
            {playback === "PAUSED" && runId && <button type="button" className="decision-submit" disabled={disabled}
              onClick={() => void control({ action: "resume", runId })}>Продолжить</button>}
            {runId && <button type="button" className="analysis-button" disabled={disabled}
              onClick={() => void control({ action: "reset", runId })}>Сбросить</button>}
            {playback !== "ERROR" && playback !== "COMPLETED" && <label className="replay-select"><span>Скорость</span>
              <select value={speed} disabled={disabled} onChange={(event) => {
                const next = Number(event.target.value) as ReplaySpeed;
                if (!runId) setPreferredSpeed(next);
                else void control({ action: "speed", runId, speed: next });
              }}>
                {SPEEDS.map((value) => <option key={value} value={value}>×{value}</option>)}
              </select>
            </label>}
            {connected && frame && !canOperate && <span className="replay-access">Управляет другой мастер</span>}
          </> : <span className="replay-access">Только просмотр · ×{speed}</span>}
        </div>
        <ReplaySeek key={runId ?? "idle"} projection={projection} revision={revision} busy={requesting}
          disabled={!connected || !frame?.canSeek}
          onSeek={(virtualMs) => runId ? control({ action: "seek", runId, revision, virtualMs }) : Promise.resolve(false)} />
        {!connected && <div className="replay-connection"><span role="status">{frame ? "Соединение прервано. Подключение…" : "Подключение к мониторингу…"}</span>
          <button className="analysis-button" type="button" onClick={reconnect}>Подключиться</button></div>}
        {error && <p className="replay-error" role="alert">{error}</p>}
        {playback === "ERROR" && <p className="replay-error" role="alert">Воспроизведение прервано. Сбросьте эмуляцию для повторного запуска.</p>}
      </section>
      <div className="replay-monitor-grid">
        <ReplayMetrics projection={projection} completed={reconciled} />
        <MachinePanel state={projection?.machineState ?? null} playback={reconciled ? "COMPLETED" : playback} />
      </div>
      <LiveTimeline projection={projection} selected={stop?.sourceId ?? null}
        onSelect={(sourceId) => setStopSelection({ runId, revision, sourceId })} />
      {stop && projection && <StopEvidenceView stop={stop} virtualMs={projection.virtualMs} events={events} />}
      {frame?.reconciliation && <ReplayReconciliation reconciliation={frame.reconciliation} />}
      <ReplayJournal key={`${runId ?? "idle"}:${revision}`} events={events} />
    </WorkspaceShell>
  );
}

function ReplayMetrics({ projection, completed }: { projection: Projection | null; completed: boolean }) {
  // The server projection sums CYCLE_COMPLETED output and elapsed RUN/STOP intervals.
  // QUALITY_RECORDED supplies produced and rejected counts at shift end to derive good output and OEE.
  return (
    <section className="surface replay-metrics" aria-labelledby="replay-metrics-heading">
      <div className="section-heading">
        <h2 id="replay-metrics-heading" className="panel-title">{completed ? "Итоги смены" : "Показатели по принятым событиям"}</h2>
        {projection && !completed && <span className="replay-access">Предварительно</span>}
      </div>
      <dl className="replay-metric-grid">
        {liveKeys.map((key) => <div key={key}>
          <dt>{METRIC_LABELS[key]}</dt><dd data-metric={key}>{metricValue(key, projection?.metrics[key] ?? null)}</dd>
        </div>)}
      </dl>
      <div className="replay-metric-note">
        {projection && <span>План годных <strong>{countLabel(projection.metrics.targetGood)} шт.</strong></span>}
        {projection && <span>Плановое время <strong>{metricValue("plannedSeconds", projection.metrics.plannedSeconds)}</strong></span>}
        {projection && <span>Перерыв <strong>{metricValue("breakSeconds", projection.metrics.breakSeconds)}</strong></span>}
        {projection?.metrics.good === null && <span className="text-warning">Ожидаются данные ОТК</span>}
      </div>
    </section>
  );
}

function ReplayReconciliation({ reconciliation }: { reconciliation: Reconciliation }) {
  // reconcileReplay compares the event-derived totals and STOP boundaries with investigateShift.
  return (
    <section className="surface replay-reconciliation" aria-labelledby="replay-reconcile-heading">
      <div className="section-heading">
        <h2 id="replay-reconcile-heading" className="panel-title">Сверка с исторической сменой S01</h2>
        <span data-matches={reconciliation.matches}>{reconciliation.matches ? "Расхождений нет" : "Есть расхождения"}</span>
      </div>
      <table>
        <thead><tr><th scope="col">Показатель</th><th scope="col">Эмуляция</th><th scope="col">История</th><th scope="col">Разница</th></tr></thead>
        <tbody>{reconciliation.metrics.map(({ key, received, reference, delta, matches }) => (
          <tr key={key} data-reconcile={key} data-matches={matches}>
            <th scope="row">{METRIC_LABELS[key]}</th><td>{metricValue(key, received)}</td><td>{metricValue(key, reference)}</td>
            <td>{delta === null ? "—" : delta === 0 ? "0" : rates.includes(key) ? `${countLabel(delta * 100)} п.п.`
              : key.endsWith("Seconds") ? `${countLabel(delta)} с` : countLabel(delta)}</td>
          </tr>
        ))}</tbody>
      </table>
      <ul className="replay-stop-checks">{reconciliation.stops.map((stop) => (
        <li key={stop.id} data-matches={stop.matches}><code>{stop.id}</code>
          <span>{stop.start && stop.end ? sourceInterval({ start: stop.start, end: stop.end }) : "Интервал отсутствует"}</span>
          <span>{metricValue("stopSeconds", stop.receivedSeconds)}</span>
          <strong>{stop.matches ? "Совпадает" : "Расхождение"}</strong></li>
      ))}</ul>
    </section>
  );
}
