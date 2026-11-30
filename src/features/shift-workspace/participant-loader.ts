import { investigateShift } from "../../domain/investigation";
import type { ShiftDataset } from "../../domain/types";

type Bundle = "basic" | "advanced";

// Canonical bundles are immutable for the lifetime of a release process.
export function createParticipantLoader(readBundle: (bundle: Bundle) => Promise<ShiftDataset[]>) {
  const bundles = new Map<Bundle, Promise<ShiftDataset[]>>();
  function loadBundle(bundle: Bundle) {
    let pending = bundles.get(bundle);
    if (!pending) {
      pending = readBundle(bundle).catch((error: unknown) => {
        bundles.delete(bundle);
        throw error;
      });
      bundles.set(bundle, pending);
    }
    return pending;
  }

  let shifts: Promise<ReturnType<typeof project>> | undefined;
  function project(datasets: ShiftDataset[]) {
    return datasets.map((dataset) => ({ shift: dataset.shift, ...investigateShift(dataset) }));
  }

  function loadShifts() {
    shifts ??= Promise.all([loadBundle("basic"), loadBundle("advanced")])
      .then((datasets) => project(datasets.flat()))
      .catch((error: unknown) => {
        shifts = undefined;
        throw error;
      });
    return shifts;
  }
  return { loadBundle, loadShifts };
}
