import type { ReplayEvent } from "./events";
import type { Projection } from "./projection";
import type { Reconciliation } from "./reconcile";

export const SPEEDS = [60, 120, 300, 600] as const;
export type ReplaySpeed = typeof SPEEDS[number];
export const DEFAULT_SPEED: ReplaySpeed = 300;
export type Playback = "IDLE" | "PLAYING" | "PAUSED" | "COMPLETED" | "ERROR";
export type ReplayAction =
  | { action: "start"; runId: null; speed: ReplaySpeed }
  | { action: "pause" | "resume" | "reset"; runId: string }
  | { action: "speed"; runId: string; speed: ReplaySpeed }
  | { action: "seek"; runId: string; revision: number; virtualMs: number };

export interface ReplayCursor { runId: string | null; revision: number; sequence: number }
export const INITIAL_REPLAY_CURSOR: ReplayCursor = { runId: null, revision: 0, sequence: 0 };
export interface ReplayFrame extends ReplayCursor {
  playback: Playback;
  speed: ReplaySpeed;
  canControl: boolean;
  canSeek: boolean;
  projection: Projection | null;
  reconciliation: Reconciliation | null;
  events: ReplayEvent[];
}
