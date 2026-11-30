import { Activity, CircleAlert, LoaderCircle } from "lucide-react";
import { connection } from "next/server";
import { Suspense } from "react";
import { ShiftImportError } from "@/domain/import-shifts";
import { requireUser } from "../auth/runtime";
import { loadHistoricalShifts } from "@/features/data-ingestion/runtime";
import { buildSummaries } from "../downtime-decisions/projections";
import { getInvestigationRepository } from "../downtime-decisions/runtime";
import { journalEntries, paginateJournal, readJournalFilters } from "./journal-data";
import { stopListItem } from "./presentation";
import { JournalWorkspace, ShiftWorkspace } from "./shift-workspace";

export type WorkspaceSearchParams = Promise<Record<string, string | string[] | undefined>>;
type WorkspaceRequest = { view: "overview" | "journal"; searchParams: WorkspaceSearchParams };

export function WorkspacePage(request: WorkspaceRequest) {
  return (
    <Suspense fallback={
      <div className="workspace-state" role="status">
        <LoaderCircle className="motion-safe:animate-spin text-accent" />
        Загрузка данных смен
      </div>
    }>
      <ParticipantWorkspace {...request} />
    </Suspense>
  );
}

async function ParticipantWorkspace({ view, searchParams }: WorkspaceRequest) {
  await connection();
  const user = await requireUser();
  let data: Awaited<ReturnType<typeof loadWorkspace>>;
  try {
    data = await loadWorkspace({ view, searchParams });
  } catch (error) {
    const detail = error instanceof ShiftImportError
      ? error.message
      : "Проверьте файлы исходных данных и доступ к локальному хранилищу.";

    return (
      <main className="workspace-state">
        <div className="flex items-center gap-2 font-semibold"><Activity size={19} /> ShiftLens</div>
        <section className="surface max-w-lg p-6" aria-labelledby="load-error">
          <CircleAlert className="mb-3 text-loss" aria-hidden="true" />
          <h1 id="load-error" className="text-xl font-semibold">Не удалось загрузить смены</h1>
          <p className="mt-2 text-muted">{detail}</p>
          <form method="get"><button type="submit" className="mt-4 font-medium text-accent underline">Повторить загрузку</button></form>
        </section>
      </main>
    );
  }
  const account = { displayName: user.displayName, role: user.role };
  return data.view === "journal" ? <JournalWorkspace {...data.props} user={account} /> : <ShiftWorkspace {...data.props} user={account} />;
}

async function loadWorkspace({ view, searchParams }: WorkspaceRequest) {
  const params = new URLSearchParams(Object.entries(await searchParams).flatMap(([key, value]) =>
    typeof value === "string" ? [[key, value]] : []));
  const filters = readJournalFilters(params);
  const shifts = await loadHistoricalShifts();
  const catalog = shifts.map(({ shift: { machine_id, shift_id } }) => ({ machine_id, shift_id }));
  const { machine, shift: selectedShift } = filters;
  const context = { machine, shift: selectedShift };
  const matching = shifts.filter(({ shift }) => (!machine || shift.machine_id === machine) && (!selectedShift || shift.shift_id === selectedShift));
  const common = { catalog, context, currentQuery: Object.fromEntries(params) };
  const { summaries: readSummaries } = getInvestigationRepository();
  if (view === "journal") {
    const summaries = buildSummaries(matching, readSummaries);
    const journal = paginateJournal(journalEntries(matching, summaries), filters, params.get("page"));
    return { view, props: { ...common, filters, journal } };
  }
  const current = (machine || selectedShift ? matching[0] : undefined)
    ?? shifts.find(({ shift }) => shift.machine_id === "TPA-01" && shift.shift_id === "S01") ?? shifts[0];
  const summaries = buildSummaries(current ? [current] : [], readSummaries);
  const overview = current && { ...current, stops: current.stops.map(stopListItem) };
  return { view, props: { ...common, current: overview, summaries } };
}
