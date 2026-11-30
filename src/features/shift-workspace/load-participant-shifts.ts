import "server-only";

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { importShifts, SHIFT_CSV_FILES } from "@/domain/import-shifts";
import { createParticipantLoader } from "./participant-loader";

async function readParticipantBundle(bundle: "basic" | "advanced") {
  const entries = await Promise.all(SHIFT_CSV_FILES.map(async (file) => [
    file,
    bundle === "basic"
      ? await readFile(join(process.cwd(), "data", "basic", "S01", file), "utf8")
      : await readFile(join(process.cwd(), "data", "advanced", file), "utf8"),
  ] as const));
  return importShifts(Object.fromEntries(entries));
}

export const { loadBundle: loadParticipantBundle, loadShifts: loadParticipantShifts } = createParticipantLoader(readParticipantBundle);
