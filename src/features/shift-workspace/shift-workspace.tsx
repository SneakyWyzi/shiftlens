"use client";

import {
  Activity, ChartNoAxesCombined, ChevronDown, ChevronRight, Database, LayoutDashboard, ListChecks,
} from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { DowntimeBreakdown, StopLog } from "./downtime";
import { OeeCard } from "./oee";
import { ProductionSummary, ShiftOverview } from "./overview";
import { countLabel } from "./presentation";
import type { ShiftInvestigation } from "./presentation";
import { StopPanel } from "./stop-panel";
import { Timeline } from "./timeline";

const navigation = [
  { id: "overview", label: "Обзор смены", icon: LayoutDashboard },
  { id: "stop-log", label: "Журнал остановок", icon: ListChecks },
  { id: "analytics", label: "Аналитика", icon: ChartNoAxesCombined },
] as const;

function subscribeToHash(callback: () => void) {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
}

function currentSection() {
  return navigation.find(({ id }) => window.location.hash === `#${id}`) ?? navigation[0];
}

export function ShiftWorkspace({ shifts }: { shifts: readonly ShiftInvestigation[] }) {
  const [selection, setSelection] = useState(() => (
    shifts.find(({ shift }) => shift.machine_id === "TPA-01" && shift.shift_id === "S01") ?? shifts[0]
  )?.shift);
  const current = shifts.find(({ shift }) => shift.machine_id === selection?.machine_id && shift.shift_id === selection.shift_id);
  const machines = Array.from(new Set(shifts.map(({ shift }) => shift.machine_id))).sort();
  const machineShifts = shifts.filter(({ shift }) => shift.machine_id === current?.shift.machine_id);
  const section = useSyncExternalStore(subscribeToHash, currentSection, () => navigation[0]);

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">К содержанию</a>
      <aside className="sidebar">
        <a className="brand" href="#overview" aria-label="ShiftLens, обзор смены">
          <Activity className="brand-icon" size={21} strokeWidth={1.8} />
          <span>ShiftLens</span>
        </a>
        <nav aria-label="Разделы рабочего пространства" className="sidebar-nav">
          {navigation.map(({ id, label, icon: Icon }) => (
            <a key={id} href={`#${id}`} title={label} aria-current={section.id === id ? "location" : undefined}>
              <Icon size={17} /><span>{label}</span>
            </a>
          ))}
        </nav>
        <div className="sidebar-source">
          <Database size={16} />
          <div><span>Данные кейса</span><span>{countLabel(shifts.length)} смен · CSV</span></div>
        </div>
      </aside>
      <div className="app-content">
        <header className="topbar">
          <div className="breadcrumbs"><span>Производство</span><ChevronRight size={13} aria-hidden="true" /><strong>{section.label}</strong></div>
          {current && (
            <div className="shift-selectors" role="group" aria-label="Выбор станка и смены">
              <label className="select-control">
                <span>Станок</span>
                <select aria-label="Станок" value={current.shift.machine_id} onChange={(event) => {
                  const first = shifts.find(({ shift }) => shift.machine_id === event.target.value);
                  if (first) setSelection(first.shift);
                }}>
                  {machines.map((machine) => <option key={machine} value={machine}>{machine}</option>)}
                </select>
                <ChevronDown size={15} aria-hidden="true" />
              </label>
              <label className="select-control">
                <span>Смена</span>
                <select aria-label="Смена" value={current.shift.shift_id} onChange={(event) => {
                  const next = machineShifts.find(({ shift }) => shift.shift_id === event.target.value);
                  if (next) setSelection(next.shift);
                }}>
                  {machineShifts.map(({ shift }) => <option key={shift.shift_id} value={shift.shift_id}>{shift.shift_id}</option>)}
                </select>
                <ChevronDown size={15} aria-hidden="true" />
              </label>
            </div>
          )}
        </header>
        <main id="main-content" className="workspace" tabIndex={-1}>
          {current ? (
            <ShiftView key={JSON.stringify([current.shift.machine_id, current.shift.shift_id])} investigation={current} />
          ) : (
            <section id="overview" className="surface p-6"><h1 className="text-xl font-semibold">Нет загруженных смен</h1><p className="mt-2 text-muted">Добавьте файлы CSV набора данных кейса.</p></section>
          )}
        </main>
      </div>
    </div>
  );
}

function ShiftView({ investigation }: { investigation: ShiftInvestigation }) {
  const [selection, setSelection] = useState<{ id: string; open: boolean } | null>(null);
  const selectedStop = investigation.stops.find((stop) => stop.recordId === selection?.id);
  const selectStop = (id: string) => setSelection({ id, open: true });

  return (
    <>
      <ShiftOverview {...investigation} />
      <div className="monitor-grid">
        <ProductionSummary metrics={investigation.metrics} />
        <OeeCard metrics={investigation.metrics} />
      </div>
      <Timeline investigation={investigation} selectedId={selectedStop?.recordId ?? null} onSelect={selectStop} />
      <div className="investigation-grid">
        <StopLog stops={investigation.stops} selectedId={selectedStop?.recordId ?? null} onSelect={selectStop} />
        <DowntimeBreakdown seconds={investigation.metrics.stopSeconds} />
      </div>
      {selection?.open && selectedStop && (
        <StopPanel key={selectedStop.recordId} stop={selectedStop} shift={investigation.shift} onClose={() => setSelection({ id: selectedStop.recordId, open: false })} />
      )}
    </>
  );
}
