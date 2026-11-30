import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { importShifts, SHIFT_CSV_FILES } from "../../domain/import-shifts";
import { createParticipantLoader } from "./participant-loader";

const basic = importShifts(Object.fromEntries(SHIFT_CSV_FILES.map((file) => [
  file, readFileSync(join("data/basic/S01", file), "utf8"),
])));

it("shares concurrent immutable loads and starts cold with a new loader", async () => {
  const read = vi.fn(async (bundle: string) => bundle === "basic" ? basic : []);
  const cached = createParticipantLoader(read);
  const [first, parallel, replay] = await Promise.all([cached.loadShifts(), cached.loadShifts(), cached.loadBundle("basic")]);
  expect(first).toBe(parallel);
  expect(await cached.loadShifts()).toBe(first);
  expect(replay).toBe(basic);
  expect(read).toHaveBeenCalledTimes(2);
  expect(first[0].metrics.oee).toBeCloseTo(0.76);
  expect(await createParticipantLoader(read).loadShifts()).toEqual(first);
  expect(read).toHaveBeenCalledTimes(4);
});

it("retries the failed bundle without rereading the valid bundle", async () => {
  const read = vi.fn<(bundle: string) => Promise<typeof basic>>()
    .mockRejectedValueOnce(new Error("fixture read failed"))
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(basic);
  const cached = createParticipantLoader(read);
  await expect(cached.loadShifts()).rejects.toThrow("fixture read failed");
  await expect(cached.loadShifts()).resolves.toHaveLength(1);
  expect(read.mock.calls).toEqual([["basic"], ["advanced"], ["basic"]]);
});
