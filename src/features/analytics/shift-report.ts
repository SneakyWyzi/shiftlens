import type { ImportedShiftProvenance } from "../data-ingestion/contracts";
import { aggregateDowntime } from "../downtime-decisions/aggregation";
import type { SummaryIndex } from "../downtime-decisions/contracts";
import type { ShiftInvestigation } from "../shift-workspace/presentation";

export type ReportSource = { kind: "participant_case" } | ({ kind: "imported_csv" } & ImportedShiftProvenance);

export function makeShiftReport(entry: ShiftInvestigation, summaries: SummaryIndex, provenance: ReportSource, generatedAt: Date) {
  const { shift, metrics } = entry;
  const downtime = aggregateDowntime(entry, summaries);
  return {
    schemaVersion: 1 as const,
    generatedAt: generatedAt.toISOString(),
    shift: {
      machineId: shift.machine_id, shiftId: shift.shift_id, product: shift.product,
      startAt: shift.start.source, endAt: shift.end.source,
    },
    production: {
      targetGood: metrics.targetGood, produced: metrics.produced, good: metrics.good,
      rejected: metrics.rejected, shortfall: metrics.shortfall,
    },
    timeSeconds: {
      planned: metrics.plannedSeconds, run: metrics.runSeconds, downtime: metrics.stopSeconds, unknownSignal: metrics.noSignalSeconds,
    },
    efficiency: {
      availability: metrics.availability, performance: metrics.performance, quality: metrics.quality, oee: metrics.oee,
    },
    downtimeSeconds: { confirmedByCategory: downtime.categories, unclassified: downtime.unclassified },
    dataQuality: { plannedSignalCoverage: metrics.plannedSignalCoverage, qualityScope: metrics.qualityScope },
    provenance,
  };
}

type ShiftReport = ReturnType<typeof makeShiftReport>;

function csvCell(value: string | number | null) {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  // A visible text prefix survives spreadsheet re-saving. JSON retains the exact source value.
  const safe = /^[\s\p{Cf}]*[=+\-@＝＋－＠\p{Cc}]/u.test(value) ? `text:${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function shiftReportCsv(report: ShiftReport) {
  const { shift, production, timeSeconds, efficiency, downtimeSeconds, dataQuality, provenance } = report;
  const category = downtimeSeconds.confirmedByCategory;
  const imported = provenance.kind === "imported_csv" ? provenance : null;
  const row = {
    schema_version: report.schemaVersion, generated_at: report.generatedAt,
    machine_id: shift.machineId, shift_id: shift.shiftId, product: shift.product, start_at: shift.startAt, end_at: shift.endAt,
    target_good: production.targetGood, produced: production.produced, good: production.good,
    rejected: production.rejected, shortfall: production.shortfall,
    planned_seconds: timeSeconds.planned, run_seconds: timeSeconds.run, downtime_seconds: timeSeconds.downtime, unknown_signal_seconds: timeSeconds.unknownSignal,
    availability: efficiency.availability, performance: efficiency.performance, quality: efficiency.quality, oee: efficiency.oee,
    breakdown_seconds: category.breakdown, changeover_seconds: category.changeover,
    material_wait_seconds: category.material_wait, other_seconds: category.other, unclassified_seconds: downtimeSeconds.unclassified,
    planned_signal_coverage: dataQuality.plannedSignalCoverage, quality_scope: dataQuality.qualityScope,
    provenance_kind: provenance.kind, package_id: imported?.packageId ?? null, package_content_hash: imported?.contentHash ?? null,
    package_schema_version: imported?.packageSchemaVersion ?? null, package_activated_at: imported?.activatedAt ?? null,
  };
  return `\uFEFF${Object.keys(row).join(",")}\r\n${Object.values(row).map(csvCell).join(",")}\r\n`;
}
