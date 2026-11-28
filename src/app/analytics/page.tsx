import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { requireUser } from "@/features/auth/runtime";
import { can } from "@/features/auth/permissions";
import { parseAnalyticsFilters } from "@/features/analytics/filters";
import type { AnalyticsQuery } from "@/features/analytics/filters";
import { loadAnalyticsFor } from "@/features/analytics/load";
import { AnalyticsShell } from "@/features/analytics/shell";
import { AnalyticsWorkspace } from "@/features/analytics/workspace";
import { buildSummaries } from "@/features/downtime-decisions/projections";
import { getInvestigationRepository } from "@/features/downtime-decisions/runtime";
import { loadParticipantShifts } from "@/features/shift-workspace/load-participant-shifts";
import "./analytics.css";

export default function AnalyticsPage({ searchParams }: { searchParams: Promise<AnalyticsQuery> }) {
  return <Suspense fallback={<p className="workspace-state" role="status">Загрузка аналитики…</p>}>
    <AnalyticsContent searchParams={searchParams} />
  </Suspense>;
}

async function AnalyticsContent({ searchParams }: { searchParams: Promise<AnalyticsQuery> }) {
  await connection();
  const { displayName, role } = await requireUser();
  if (!can(role, "viewAnalytics")) redirect("/");
  const user = { displayName, role };
  const filters = parseAnalyticsFilters(await searchParams);
  if (!filters) return <AnalyticsShell user={user}><section className="surface analytics-empty" role="alert">
    <h1 className="panel-title">Проверьте фильтры аналитики</h1><p>Станок, смена или диапазон дат задан неверно.</p><a href="/analytics">Сбросить фильтры</a>
  </section></AnalyticsShell>;
  let data;
  try {
    data = await loadAnalyticsFor(role, filters, {
      shifts: loadParticipantShifts,
      summaries: (shifts) => buildSummaries(shifts, getInvestigationRepository().summary),
    });
  } catch {
    return <AnalyticsShell user={user}><section className="surface analytics-empty" role="alert">
      <h1 className="panel-title">Не удалось загрузить аналитику</h1><a href="/analytics">Повторить загрузку</a>
    </section></AnalyticsShell>;
  }
  if (!data) redirect("/");
  const context: Record<string, string> = data.selected ? { machine: data.selected.shift.machine_id, shift: data.selected.shift.shift_id } : {};
  return <AnalyticsShell user={user} context={context} currentQuery={filters}><AnalyticsWorkspace data={data} filters={filters} /></AnalyticsShell>;
}
