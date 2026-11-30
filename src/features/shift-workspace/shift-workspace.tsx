"use client";

import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { ShiftKey } from "@/domain/types";
import type { Role, UserIdentity } from "../auth/permissions";
import { aggregateDowntime } from "../downtime-decisions/aggregation";
import { locateStop, stopKey } from "../downtime-decisions/contracts";
import type { StopSummary, SummaryIndex } from "../downtime-decisions/contracts";
import { DowntimeBreakdown, StopLog } from "./downtime";
import { OeeCard } from "./oee";
import { ProductionSummary, ShiftOverview } from "./overview";
import type { ShiftViewData } from "./presentation";
import { journalQuery } from "./journal-data";
import type { JournalFilters, JournalPage } from "./journal-data";
import { StopJournal } from "./stop-journal";
import { StopPanel } from "./stop-panel";
import { Timeline } from "./timeline";
import { withContext, WorkspaceShell } from "./workspace-shell";

interface WorkspaceContext {
  catalog: readonly ShiftKey[];
  context: Record<string, string>;
  currentQuery: Record<string, string>;
  user: Pick<UserIdentity, "displayName" | "role">;
}

export function ShiftWorkspace({ catalog, context, currentQuery, current, summaries, user }: WorkspaceContext & {
  current?: ShiftViewData;
  summaries: SummaryIndex;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [patch, setPatch] = useState<{ source: SummaryIndex; summaries: SummaryIndex }>();
  const visibleSummaries = patch?.source === summaries ? { ...summaries, ...patch.summaries } : summaries;
  const machines = Array.from(new Set(catalog.map(({ machine_id }) => machine_id))).sort();
  const machineShifts = catalog.filter(({ machine_id }) => machine_id === current?.shift.machine_id);
  const changeShift = ({ machine_id, shift_id }: ShiftKey) => startTransition(() =>
    router.replace(withContext("/", { machine: machine_id, shift: shift_id }), { scroll: false }));
  function updateSummary(key: string, summary: StopSummary) {
    setPatch((previous) => ({ source: summaries, summaries: {
      ...(previous?.source === summaries ? previous.summaries : {}), [key]: summary,
    } }));
    router.refresh();
  }

  return (
    <WorkspaceShell user={user} view="overview" context={context} currentQuery={currentQuery}
      toolbar={current && (
            <div className="shift-selectors" role="group" aria-label="Выбор станка и смены" aria-busy={pending}>
              <label className="select-control">
                <span>Станок</span>
                <select aria-label="Станок" value={current.shift.machine_id} disabled={pending} onChange={(event) => {
                  const first = catalog.find(({ machine_id }) => machine_id === event.target.value);
                  if (first) changeShift(first);
                }}>
                  {machines.map((machine) => <option key={machine} value={machine}>{machine}</option>)}
                </select>
                <ChevronDown size={15} aria-hidden="true" />
              </label>
              <label className="select-control">
                <span>Смена</span>
                <select aria-label="Смена" value={current.shift.shift_id} disabled={pending} onChange={(event) => {
                  const next = machineShifts.find(({ shift_id }) => shift_id === event.target.value);
                  if (next) changeShift(next);
                }}>
                  {machineShifts.map(({ shift_id }) => <option key={shift_id} value={shift_id}>{shift_id}</option>)}
                </select>
                <ChevronDown size={15} aria-hidden="true" />
              </label>
            </div>
      )}>
          {current ? (
            <ShiftView key={JSON.stringify([current.shift.machine_id, current.shift.shift_id])} investigation={current}
              summaries={visibleSummaries} role={user.role} onSummary={updateSummary} />
          ) : (
            <section id="overview" className="surface p-6"><h1 className="text-xl font-semibold">Нет загруженных смен</h1><p className="mt-2 text-muted">Добавьте файлы CSV набора данных кейса.</p></section>
          )}
    </WorkspaceShell>
  );
}

export function JournalWorkspace({ catalog, context, currentQuery, user, filters, journal }: WorkspaceContext & {
  filters: JournalFilters;
  journal: JournalPage;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  function changeFilters(next: JournalFilters | null) {
    startTransition(() => router.replace(withContext("/stops", journalQuery(next)), { scroll: false }));
  }
  return (
    <WorkspaceShell user={user} view="journal" context={context} currentQuery={currentQuery}>
      <StopJournal catalog={catalog} journal={journal} filters={filters} role={user.role} pending={pending}
        onFilters={changeFilters} onSummary={() => router.refresh()} />
    </WorkspaceShell>
  );
}

function ShiftView({ investigation, summaries, role, onSummary }: {
  investigation: ShiftViewData;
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
