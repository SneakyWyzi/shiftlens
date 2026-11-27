import { Activity, CircleAlert, LoaderCircle } from "lucide-react";
import { connection } from "next/server";
import { Suspense } from "react";
import { ShiftImportError } from "@/domain/import-shifts";
import { loadParticipantShifts } from "@/features/shift-workspace/load-participant-shifts";
import { ShiftWorkspace } from "@/features/shift-workspace/shift-workspace";

export default function Home() {
  return (
    <Suspense fallback={
      <div className="workspace-state" role="status">
        <LoaderCircle className="motion-safe:animate-spin text-accent" />
        Загрузка данных смен
      </div>
    }>
      <ParticipantWorkspace />
    </Suspense>
  );
}

async function ParticipantWorkspace() {
  await connection();
  let shifts;
  try {
    shifts = await loadParticipantShifts();
  } catch (error) {
    const detail = error instanceof ShiftImportError
      ? error.message
      : "Проверьте наличие файлов CSV в папках набора данных кейса.";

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
  return <ShiftWorkspace shifts={shifts} />;
}
