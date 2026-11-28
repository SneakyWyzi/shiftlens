import "server-only";

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { importShifts, SHIFT_CSV_FILES } from "@/domain/import-shifts";
import { investigateShift } from "@/domain/investigation";
import type { ShiftInvestigation } from "./presentation";

export async function loadParticipantBundle(bundle: "basic" | "advanced") {
  const entries = await Promise.all(SHIFT_CSV_FILES.map(async (file) => [
    file,
    bundle === "basic"
      ? await readFile(join(process.cwd(), "data", "basic", "S01", file), "utf8")
      : await readFile(join(process.cwd(), "data", "advanced", file), "utf8"),
  ] as const));
  return importShifts(Object.fromEntries(entries));
}

export async function loadParticipantShifts(): Promise<ShiftInvestigation[]> {
  const datasets = await Promise.all([loadParticipantBundle("basic"), loadParticipantBundle("advanced")]);

  return datasets.flat().map((dataset) => ({
    shift: dataset.shift,
    ...investigateShift(dataset),
  }));
}
