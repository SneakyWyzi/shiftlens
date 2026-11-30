import { basename } from "node:path";
import { BackupError, createSnapshot, restoreSnapshot, verifySnapshot } from "../src/lib/sqlite-backup.ts";

const [action, source, target, keep = "14", ...extra] = process.argv.slice(2);
try {
  if (action === "backup" && source && target && /^\d{1,4}$/.test(keep) && !extra.length) {
    const snapshot = await createSnapshot(source, target, Number(keep));
    console.log(`Verified SQLite backup: ${basename(snapshot)}`);
  } else if (action === "verify" && source && process.argv.length === 4) {
    verifySnapshot(source);
    console.log("SQLite integrity and foreign keys verified.");
  } else if (action === "restore" && source && target && process.argv.length === 5) {
    await restoreSnapshot(source, target);
    console.log(`Verified SQLite restore: ${basename(target)}`);
  } else {
    throw new BackupError("Usage: sqlite-backup.mjs backup SOURCE DIRECTORY [KEEP] | verify SNAPSHOT | restore SNAPSHOT NEW.sqlite");
  }
} catch (error) {
  console.error(error instanceof BackupError ? error.message : "SQLite backup operation failed. Check paths, permissions, disk space and database integrity.");
  process.exitCode = 1;
}
