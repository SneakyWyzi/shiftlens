import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const expected = JSON.parse(readFileSync(new URL("../data/canonical-sha256.json", import.meta.url), "utf8"));
const mismatches = [];
for (const [file, hash] of Object.entries(expected)) {
  try {
    // Git may check out the original LF blobs as CRLF on Windows. Keep the BOM.
    const content = readFileSync(file).toString("latin1").replaceAll("\r\n", "\n");
    if (createHash("sha256").update(content, "latin1").digest("hex") !== hash) mismatches.push(file);
  } catch {
    mismatches.push(file);
  }
}
if (mismatches.length) {
  console.error("Canonical CSV SHA-256 mismatch or missing file:", mismatches.join(", "));
  process.exitCode = 1;
} else {
  console.log(`Verified ${Object.keys(expected).length} canonical CSV files against Git LF SHA-256 values.`);
}
