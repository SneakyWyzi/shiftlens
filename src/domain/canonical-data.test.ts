import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";

it("checks the original CSV manifest independently of the current checkout baseline", () => {
  const fixture = mkdtempSync(join(tmpdir(), "shiftlens-canonical-"));
  const script = resolve("scripts/check-canonical-data.mjs");
  const files = Object.keys(JSON.parse(readFileSync("data/canonical-sha256.json", "utf8")));
  try {
    expect(files).toHaveLength(14);
    for (const file of files) {
      const copy = join(fixture, file);
      mkdirSync(dirname(copy), { recursive: true });
      copyFileSync(file, copy);
    }
    const run = () => spawnSync(process.execPath, [script], { cwd: fixture, encoding: "utf8" });
    expect(run().status).toBe(0);
    appendFileSync(join(fixture, "data/basic/S01/states.csv"), "\n");
    const failure = run();
    expect(failure.status).toBe(1);
    expect(failure.stderr).toContain("data/basic/S01/states.csv");
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
