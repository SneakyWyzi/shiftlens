import type { investigateShift } from "../../domain/investigation";
import type { Projection } from "./projection";

export const METRIC_LABELS = {
  shiftSeconds: "Длительность смены", breakSeconds: "Плановый перерыв", plannedSeconds: "Плановое время",
  runSeconds: "Работа", stopSeconds: "Простой", produced: "Выпуск", good: "Годные изделия", rejected: "Брак",
  availability: "Доступность", performance: "Производительность", quality: "Качество", oee: "OEE",
  targetGood: "План годных", shortfall: "Недовыпуск", theoreticalMaximum: "Теоретический максимум",
} as const;

export type MetricKey = keyof typeof METRIC_LABELS;
type Historical = ReturnType<typeof investigateShift>;

export function reconcileReplay(live: Projection, historical: Historical) {
  const metrics = (Object.keys(METRIC_LABELS) as MetricKey[]).map((key) => {
    const received = live.metrics[key];
    const reference = historical.metrics[key];
    const delta = received !== null && reference !== null ? received - reference : null;
    return { key, received, reference, delta, matches: delta !== null && Math.abs(delta) < 1e-9 };
  });
  const observed = live.timeline.filter(({ state }) => state === "STOP");
  const ids = new Set([...observed.map(({ sourceId }) => sourceId), ...historical.stops.map(({ recordId }) => recordId)]);
  const stops = [...ids].map((id) => {
    const actual = observed.find(({ sourceId }) => sourceId === id);
    const reference = historical.stops.find(({ recordId }) => recordId === id);
    const receivedSeconds = actual?.end ? (actual.end.epochMs - actual.start.epochMs) / 1000 : null;
    return {
      id, start: actual?.start ?? null, end: actual?.end ?? null,
      referenceStart: reference?.start ?? null, referenceEnd: reference?.end ?? null,
      receivedSeconds, referenceSeconds: reference?.durationSeconds ?? null,
      matches: Boolean(actual?.end && reference && actual.start.epochMs === reference.start.epochMs
        && actual.end.epochMs === reference.end.epochMs && receivedSeconds === reference.durationSeconds),
    };
  });
  return { metrics, stops, matches: live.producedMatchesQuality === true && metrics.every((row) => row.matches) && stops.every((row) => row.matches) };
}

export type Reconciliation = ReturnType<typeof reconcileReplay>;
