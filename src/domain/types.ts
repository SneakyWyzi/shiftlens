export const MACHINE_STATES = ["RUN", "STOP", "BREAK", "NO_SIGNAL"] as const;
export const QUALITY_SCOPES = ["whole_shift", "observed_cycles_only"] as const;

export type MachineState = (typeof MACHINE_STATES)[number];
export type QualityScope = (typeof QUALITY_SCOPES)[number];

export interface ShiftKey {
  readonly machine_id: string;
  readonly shift_id: string;
}

export interface SourceTime {
  readonly source: string;
  readonly epochMs: number;
}

export interface Interval {
  readonly start: SourceTime;
  readonly end: SourceTime;
}

export interface Shift extends ShiftKey, Interval {
  readonly product: string;
  readonly planned_seconds: number;
  readonly ideal_cycle_s: number;
  readonly active_cavities: number;
  readonly target_good: number;
}

export type PlannedBreak = ShiftKey & Interval;

export interface StateRecord extends ShiftKey, Interval {
  readonly record_id: string;
  readonly state: MachineState;
}

export interface MachineMessage extends ShiftKey {
  readonly record_id: string;
  readonly time: SourceTime;
  readonly message: string;
}

export interface SupervisorNote extends ShiftKey, Interval {
  readonly record_id: string;
  readonly comment: string;
}

export interface QualitySummary extends ShiftKey {
  readonly scope: QualityScope;
  readonly produced: number;
  readonly rejected: number;
}

export interface Cycle extends ShiftKey {
  readonly cycle_no: number;
  readonly end: SourceTime;
  readonly duration_s: number;
  readonly produced: number;
}

export interface ShiftDataset {
  readonly shift: Shift;
  readonly plannedBreaks: readonly PlannedBreak[];
  readonly states: readonly StateRecord[];
  readonly messages: readonly MachineMessage[];
  readonly notes: readonly SupervisorNote[];
  readonly quality: QualitySummary;
  readonly cycles: readonly Cycle[];
}
