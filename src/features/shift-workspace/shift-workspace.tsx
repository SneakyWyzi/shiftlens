"use client";

import { ChevronDown } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import type { Role, UserIdentity } from "../auth/permissions";
import { aggregateDowntime } from "../downtime-decisions/aggregation";
import { locateStop, stopKey } from "../downtime-decisions/contracts";
import type { StopSummary, SummaryIndex } from "../downtime-decisions/contracts";
import { DowntimeBreakdown, StopLog } from "./downtime";
import { OeeCard } from "./oee";
import { ProductionSummary, ShiftOverview } from "./overview";
import type { ShiftInvestigation } from "./presentation";
import type { JournalFilters } from "./journal-data";
import { readJournalFilters, StopJournal } from "./stop-journal";
import { StopPanel } from "./stop-panel";
import { Timeline } from "./timeline";
import { withContext, WorkspaceShell } from "./workspace-shell";

export function ShiftWorkspace({ shifts, summaries, view, user }: {
  shifts: readonly ShiftInvestigation[];
  summaries: SummaryIndex;
  view: "overview" | "journal";
  user: Pick<UserIdentity, "displayName" | "role">;
}) {
  const params = useSearchParams();
  const router = useRouter();
  const filters = readJournalFilters(params);
  const { machine, shift: selectedShift } = filters;
  const [changes, setChanges] = useState<SummaryIndex>({});
  const visibleSummaries = { ...summaries };
  for (const [key, updated] of Object.entries(changes)) {
    if (visibleSummaries[key]?.fingerprint === updated.fingerprint) visibleSummaries[key] = updated;
  }
  const matching = shifts.filter(({ shift }) => (!machine || shift.machine_id === machine) && (!selectedShift || shift.shift_id === selectedShift));
  const current = (machine || selectedShift ? matching[0] : undefined)
    ?? shifts.find(({ shift }) => shift.machine_id === "TPA-01" && shift.shift_id === "S01") ?? shifts[0];
  const machines = Array.from(new Set(shifts.map(({ shift }) => shift.machine_id))).sort();
  const machineShifts = shifts.filter(({ shift }) => shift.machine_id === current?.shift.machine_id);
  const context = { machine, shift: selectedShift };
  const changeShift = (shift: ShiftInvestigation["shift"]) => window.history.replaceState(null, "", withContext("/", {
    machine: shift.machine_id, shift: shift.shift_id,
  }));
  function changeFilters(next: JournalFilters | null) {
    window.history.replaceState(null, "", withContext("/stops", next ? { ...next, sort: next.sort === "recent" ? "" : next.sort } : {}));
  }
  function updateSummary(key: string, summary: StopSummary) {
    setChanges((previous) => ({ ...previous, [key]: summary }));
    router.refresh();
  }

  return (
    <WorkspaceShell user={user} view={view} context={context} currentQuery={Object.fromEntries(params)}
      toolbar={view === "overview" && current && (
            <div className="shift-selectors" role="group" aria-label="Выбор станка и смены">
              <label className="select-control">
                <span>Станок</span>
                <select aria-label="Станок" value={current.shift.machine_id} onChange={(event) => {
                  const first = shifts.find(({ shift }) => shift.machine_id === event.target.value);
                  if (first) changeShift(first.shift);
                }}>
                  {machines.map((machine) => <option key={machine} value={machine}>{machine}</option>)}
                </select>
                <ChevronDown size={15} aria-hidden="true" />
              </label>
              <label className="select-control">
                <span>Смена</span>
                <select aria-label="Смена" value={current.shift.shift_id} onChange={(event) => {
                  const next = machineShifts.find(({ shift }) => shift.shift_id === event.target.value);
                  if (next) changeShift(next.shift);
                }}>
                  {machineShifts.map(({ shift }) => <option key={shift.shift_id} value={shift.shift_id}>{shift.shift_id}</option>)}
                </select>
                <ChevronDown size={15} aria-hidden="true" />
              </label>
            </div>
      )}>
          {view === "journal" ? (
            <StopJournal shifts={shifts} summaries={visibleSummaries} filters={filters} role={user.role} onFilters={changeFilters} onSummary={updateSummary} />
          ) : current ? (
            <ShiftView key={JSON.stringify([current.shift.machine_id, current.shift.shift_id])} investigation={current}
              summaries={visibleSummaries} role={user.role} onSummary={updateSummary} />
          ) : (
            <section id="overview" className="surface p-6"><h1 className="text-xl font-semibold">Нет загруженных смен</h1><p className="mt-2 text-muted">Добавьте файлы CSV набора данных кейса.</p></section>
          )}
    </WorkspaceShell>
  );
}

function ShiftView({ investigation, summaries, role, onSummary }: {
  investigation: ShiftInvestigation;
  summaries: SummaryIndex;
  role: Role;
  onSummary: (key: string, summary: StopSummary) => void;
}) {
  const [selection, setSelection] = useState<{ id: string; open: boolean } | null>(null);
  const selectedStop = investigation.stops.find((stop) => stop.recordId === selection?.id);
  const selectStop = (id: string) => setSelection({ id, open: true });
  const keyFor = (id: string) => stopKey(locateStop(investigation.shift, id));

  return (
    <>
      <ShiftOverview {...investigation} />
      <div className="monitor-grid">
        <ProductionSummary metrics={investigation.metrics} />
        <OeeCard metrics={investigation.metrics} />
      </div>
      <Timeline investigation={investigation} selectedId={selectedStop?.recordId ?? null} onSelect={selectStop} />
      <div className="investigation-grid">
        <StopLog stops={investigation.stops} selectedId={selectedStop?.recordId ?? null} onSelect={selectStop}
          summaryFor={(id) => summaries[keyFor(id)]} />
        <DowntimeBreakdown totals={aggregateDowntime(investigation, summaries)} />
      </div>
      {selection?.open && selectedStop && (
        <StopPanel key={selectedStop.recordId} stop={selectedStop} shift={investigation.shift} role={role}
          evidenceFingerprint={summaries[keyFor(selectedStop.recordId)]?.fingerprint}
          onClose={() => setSelection({ id: selectedStop.recordId, open: false })}
          onSummary={(summary) => onSummary(keyFor(selectedStop.recordId), summary)} />
      )}
    </>
  );
}
