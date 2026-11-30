import type { DowntimeCategory } from "../downtime-ai/contracts";
import type { CanonicalShift } from "./canonical";
import { locateStop, stopKey } from "./contracts";
import type { SummaryIndex } from "./contracts";

type DowntimeSource = Pick<CanonicalShift, "shift"> & {
  stops: readonly Pick<CanonicalShift["stops"][number], "state" | "recordId" | "durationSeconds">[];
};

export function aggregateDowntime({ shift, stops }: DowntimeSource, summaries: SummaryIndex) {
  const milliseconds: Record<DowntimeCategory, number> = { breakdown: 0, changeover: 0, material_wait: 0, other: 0 };
  let registered = 0;
  let unclassified = 0;
  for (const stop of stops) {
    if (stop.state !== "STOP") continue;
    const duration = Math.round(stop.durationSeconds * 1000);
    const category = summaries[stopKey(locateStop(shift, stop.recordId))]?.category;
    registered += duration;
    if (category) milliseconds[category] += duration;
    else unclassified += duration;
  }
  return {
    registered: registered / 1000,
    unclassified: unclassified / 1000,
    confirmed: (registered - unclassified) / 1000,
    categories: {
      breakdown: milliseconds.breakdown / 1000,
      changeover: milliseconds.changeover / 1000,
      material_wait: milliseconds.material_wait / 1000,
      other: milliseconds.other / 1000,
    },
  };
}
