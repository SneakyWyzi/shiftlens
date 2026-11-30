import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { can } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/runtime";
import { getImportRepository } from "@/features/data-ingestion/runtime";
import { ImportHistoryList, UploadForm } from "@/features/data-ingestion/workspace";
import { WorkspaceShell } from "@/features/shift-workspace/workspace-shell";
import "./imports.css";

export default function ImportsPage() {
  return <Suspense fallback={<p className="workspace-state" role="status">Загрузка реестра смен…</p>}><ImportsContent /></Suspense>;
}

async function ImportsContent() {
  await connection();
  const { displayName, role } = await requireUser();
  if (!can(role, "viewImports")) redirect("/");
  let history;
  try { history = getImportRepository().history(); }
  catch {
    return <WorkspaceShell user={{ displayName, role }} view="imports"><section className="surface import-panel" role="alert">
      <h1>Импорт смен</h1><p>Не удалось загрузить реестр. Повторите загрузку страницы.</p>
    </section></WorkspaceShell>;
  }
  return <WorkspaceShell user={{ displayName, role }} view="imports">
    <div className="import-workspace">
      <header><h1>Импорт смен</h1><p>Реестр производственных смен и источников CSV.</p></header>
      {can(role, "importShifts") && <UploadForm />}
      <ImportHistoryList history={history} />
    </div>
  </WorkspaceShell>;
}
