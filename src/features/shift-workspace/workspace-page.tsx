import { Activity, CircleAlert, LoaderCircle } from "lucide-react";
import { connection } from "next/server";
import { Suspense } from "react";
import { ShiftImportError } from "@/domain/import-shifts";
import { requireUser } from "../auth/runtime";
import { loadParticipantShifts } from "@/features/shift-workspace/load-participant-shifts";
import { buildSummaries } from "../downtime-decisions/projections";
import { getInvestigationRepository } from "../downtime-decisions/runtime";
import { ShiftWorkspace } from "./shift-workspace";

export function WorkspacePage({ view }: { view: "overview" | "journal" }) {
  return (
    <Suspense fallback={
      <div className="workspace-state" role="status">
        <LoaderCircle className="motion-safe:animate-spin text-accent" />
        Загрузка данных смен
      </div>
    }>
      <ParticipantWorkspace view={view} />
    </Suspense>
  );
}

async function ParticipantWorkspace({ view }: { view: "overview" | "journal" }) {
  await connection();
  const { displayName, role } = await requireUser();
  let shifts;
  let summaries;
  try {
    shifts = await loadParticipantShifts();
    summaries = buildSummaries(shifts, getInvestigationRepository().summary);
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
  return <ShiftWorkspace shifts={shifts} summaries={summaries} view={view} user={{ displayName, role }} />;
}
