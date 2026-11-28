import { z } from "zod";
import type { Shift } from "../../domain/types";
import type { ShiftInvestigation } from "../shift-workspace/presentation";

const identifier = z.string().min(1).max(192).refine((value) => value.trim().length > 0 && !/[\u0000-\u001f\u007f]/u.test(value));
const selection = z.tuple([identifier, identifier]);
const querySchema = z.strictObject({
  machine: z.union([identifier, z.literal("")]).optional(),
  detail: z.string().max(2400).optional(),
  from: z.union([z.iso.date(), z.literal("")]).optional(),
  to: z.union([z.iso.date(), z.literal("")]).optional(),
});

export type AnalyticsQuery = Record<string, string | string[] | undefined>;
export type AnalyticsFilters = { machine: string; detail: string; from: string; to: string };
export const emptyFilters: AnalyticsFilters = { machine: "", detail: "", from: "", to: "" };

export function analyticsLink(path: string, query: Record<string, string>) {
  const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value));
  return params.size ? `${path}?${params}` : path;
}

export function shiftKey(shift: Pick<Shift, "machine_id" | "shift_id">) {
  return JSON.stringify([shift.machine_id, shift.shift_id]);
}

export function parseAnalyticsFilters(query: AnalyticsQuery): AnalyticsFilters | null {
  const result = querySchema.safeParse(query);
  if (!result.success) return null;
  const filters = { ...emptyFilters, ...result.data };
  if (filters.from && filters.to && filters.from > filters.to) return null;
  if (filters.detail) {
    try {
      const detail = selection.safeParse(JSON.parse(filters.detail));
      if (!detail.success) return null;
      filters.detail = JSON.stringify(detail.data);
    } catch {
      return null;
    }
  }
  return filters;
}

export function selectAnalyticsShifts(entries: readonly ShiftInvestigation[], filters: AnalyticsFilters) {
  const shifts = entries.filter(({ shift }) => {
    const date = shift.start.source.slice(0, 10);
    return (!filters.machine || shift.machine_id === filters.machine)
      && (!filters.from || date >= filters.from) && (!filters.to || date <= filters.to);
  }).sort((a, b) => a.shift.start.epochMs - b.shift.start.epochMs || shiftKey(a.shift).localeCompare(shiftKey(b.shift)));
  const selected = shifts.find(({ shift }) => shiftKey(shift) === filters.detail) ?? shifts[0] ?? null;
  return { shifts, selected };
}
