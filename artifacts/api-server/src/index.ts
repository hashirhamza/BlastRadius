import app from "./app";
import { logger } from "./lib/logger";
import { db, auditsTable, stepsTable } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

// Runs interrupted by a process restart must not remain permanently "running".
const interrupted = await db.select({ id: auditsTable.id }).from(auditsTable).where(eq(auditsTable.status, "running"));
if (interrupted.length) {
  await db.update(auditsTable).set({ status: "failed", error: "Server restarted during this run. Your saved steps are available; start a new audit to retry.", coverage: "Interrupted scan; no complete conclusion." }).where(inArray(auditsTable.id, interrupted.map((a) => a.id)));
  await db.update(stepsTable).set({ status: "failed", summary: "Interrupted by server restart" }).where(eq(stepsTable.status, "running"));
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
});
