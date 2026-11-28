import { Suspense } from "react";
import { connection } from "next/server";
import { requireUser } from "@/features/auth/runtime";
import { MonitoringWorkspace } from "@/features/monitoring/workspace";
import "./monitoring.css";

export default function MonitoringPage() {
  return <Suspense fallback={<div className="workspace-state" role="status">Загрузка мониторинга…</div>}><MonitoringContent /></Suspense>;
}

async function MonitoringContent() {
  await connection();
  const { displayName, role } = await requireUser();
  return <MonitoringWorkspace user={{ displayName, role }} />;
}
