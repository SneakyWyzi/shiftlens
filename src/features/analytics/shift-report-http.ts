import { z } from "zod";
import type { ShiftKey } from "../../domain/types";
import { buildSummaries } from "../downtime-decisions/projections";
import type { openInvestigationRepository } from "../downtime-decisions/repository";
import { stopLocatorSchema } from "../downtime-ai/analysis-schema";
import type { ShiftInvestigation } from "../shift-workspace/presentation";
import { makeShiftReport, shiftReportCsv } from "./shift-report";
import type { ReportSource } from "./shift-report";

const querySchema = stopLocatorSchema.omit({ stopId: true }).extend({ format: z.enum(["csv", "json"]) });
const noStore = { "Cache-Control": "private, no-store" };

export function createShiftReportHandler(sources: {
  findShift: (identity: ShiftKey) => Promise<{ entry: ShiftInvestigation; provenance: ReportSource } | null>;
  summaries: ReturnType<typeof openInvestigationRepository>["summaries"];
}, now = () => new Date()) {
  return async (request: Request) => {
    const params = new URL(request.url).searchParams;
    const fields = Object.fromEntries(params);
    const query = querySchema.safeParse(params.size === Object.keys(fields).length ? fields : null);
    if (!query.success) return Response.json({ ok: false, error: "invalid_request" }, { status: 400, headers: noStore });

    const { machineId, shiftId, format } = query.data;
    const found = await sources.findShift({ machine_id: machineId, shift_id: shiftId });
    if (!found) return Response.json({ ok: false, error: "not_found" }, { status: 404, headers: noStore });

    const { entry, provenance } = found;
    const report = makeShiftReport(entry, buildSummaries([entry], sources.summaries), provenance, now());
    const headers = {
      ...noStore,
      "Content-Disposition": `attachment; filename="shiftlens-report.${format}"`,
      "X-Content-Type-Options": "nosniff",
    };
    return format === "json" ? Response.json(report, { headers }) : new Response(shiftReportCsv(report), {
      headers: { ...headers, "Content-Type": "text/csv; charset=utf-8" },
    });
  };
}
