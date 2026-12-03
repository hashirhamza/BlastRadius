import { Router, type IRouter, type Request, type Response } from "express";
import { randomUUID, createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, checklistTable } from "@workspace/db";
import {
  CreateAuditBody, CreateAuditResponse, GetAuditParams, GetAuditResponse, ListAuditsResponse,
  UpdateChecklistItemParams, UpdateChecklistItemBody, UpdateChecklistItemResponse, GetSamplesResponse, GetSummaryResponse,
} from "@workspace/api-zod";
import { getAudit, listAudits, updates, publish, type Audit } from "../lib/audit-store";
import { startAudit, logWorkerFailure } from "../lib/audit-engine";

const router: IRouter = Router();
let active = 0;
const activeOwners = new Set<string>();
const recent = new Map<string, number[]>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function owner(req: Request, res: Response) {
  const cookie = req.headers.cookie?.split(";").map((v) => v.trim()).find((v) => v.startsWith("br_browser="))?.slice(11);
  const id = cookie && uuid.test(cookie) ? cookie : randomUUID();
  if (id !== cookie) res.cookie("br_browser", id, { httpOnly: true, sameSite: "lax", secure: req.headers["x-forwarded-proto"] === "https", path: "/", maxAge: 365 * 86400000 });
  return createHash("sha256").update(id).digest("hex");
}

router.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

router.get("/samples", (_req, res) => {
  res.json(GetSamplesResponse.parse([
    { id: "small", name: "Small manifest", description: "4 pinned npm dependencies · live OSV lookup", input: {
      source_type: "manifest", manifest_type: "package.json",
      manifest: JSON.stringify({ name: "sample/checkout-service", dependencies: { express: "4.17.1", lodash: "4.17.20", axios: "0.21.1", minimist: "1.2.5" } }, null, 2),
      changed_files: "src/auth/session.ts\nmigrations/001_users.sql\npackage-lock.json", failure_mode: "none",
    } },
    { id: "large", name: "Larger repository", description: "expressjs/express · live GitHub + OSV · root dependencies", input: {
      source_type: "github", url: "https://github.com/expressjs/express", failure_mode: "none",
    } },
  ]));
});

router.get("/audits", async (req, res): Promise<void> => {
  res.json(ListAuditsResponse.parse(await listAudits(owner(req, res))));
});

router.get("/summary", async (req, res): Promise<void> => {
  const audits = await listAudits(owner(req, res));
  const finished = audits.filter((a) => a.status !== "running");
  res.json(GetSummaryResponse.parse({
    total_audits: audits.length,
    total_findings: audits.reduce((n, a) => n + a.findings_json.filter((f) => f.type !== "coverage").length, 0),
    completed_items: audits.reduce((n, a) => n + a.checklist.filter((c) => c.is_completed).length, 0),
    average_duration_ms: finished.length ? finished.reduce((n, a) => n + a.total_duration_ms, 0) / finished.length : 0,
  }));
});

router.post("/audits", async (req, res): Promise<void> => {
  const parsed = CreateAuditBody.safeParse(req.body);
  // Remove token from the HTTP body as soon as parsed; logger never serializes body.
  if (req.body && typeof req.body === "object") delete req.body.token;
  if (!parsed.success) { res.status(400).json({ error: "Invalid audit options. Check input type and size limits." }); return; }
  const browser = owner(req, res);
  const now = Date.now();
  for (const [key, times] of recent) if (!times.some((t) => now - t < 60000)) recent.delete(key);
  const window = (recent.get(browser) ?? []).filter((t) => now - t < 60000);
  if (active >= 4 || activeOwners.has(browser) || window.length >= 6) {
    res.status(429).json({ error: "A scan is already running or the scan limit was reached. Wait briefly before trying again." }); return;
  }
  active++; activeOwners.add(browser); recent.set(browser, [...window, now]);
  let workerStarted = false;
  try {
    const { audit, done } = await startAudit(parsed.data, browser);
    workerStarted = true;
    void done.catch(logWorkerFailure).finally(() => { active--; activeOwners.delete(browser); });
    res.status(202).json(CreateAuditResponse.parse(audit));
  } catch {
    res.status(400).json({ error: "Could not start audit. Check your GitHub URL or manifest, then try again." });
  } finally {
    if (!workerStarted) { active--; activeOwners.delete(browser); }
  }
});

router.get("/audits/:id", async (req, res): Promise<void> => {
  const params = GetAuditParams.safeParse(req.params);
  if (!params.success || !uuid.test(params.data.id)) { res.status(400).json({ error: "Invalid audit ID" }); return; }
  const audit = await getAudit(params.data.id);
  if (!audit) { res.status(404).json({ error: "Audit not found" }); return; }
  res.json(GetAuditResponse.parse(audit));
});

router.get("/audits/:id/events", async (req, res): Promise<void> => {
  const params = GetAuditParams.safeParse(req.params);
  if (!params.success || !uuid.test(params.data.id)) { res.status(400).json({ error: "Invalid audit ID" }); return; }
  const id = params.data.id;
  const audit = await getAudit(id);
  if (!audit) { res.status(404).json({ error: "Audit not found" }); return; }
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  res.write("retry: 1500\n\n");
  let closed = false;
  let heartbeat: ReturnType<typeof setInterval>;
  const cleanup = () => {
    closed = true;
    clearInterval(heartbeat);
    updates.off(id, send);
  };
  function send(snapshot: Audit) {
    if (closed || res.destroyed) return;
    res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
    if (snapshot.status !== "running") { cleanup(); res.end(); }
  }
  updates.on(id, send);
  heartbeat = setInterval(() => { if (!res.destroyed) res.write(": heartbeat\n\n"); }, 15000);
  req.on("close", cleanup);
  // Re-read after subscription to avoid a race with completion during initial lookup.
  const latest = await getAudit(id);
  if (latest) send(latest);
});

router.patch("/audits/:id/checklist/:itemId", async (req, res): Promise<void> => {
  const params = UpdateChecklistItemParams.safeParse(req.params);
  const body = UpdateChecklistItemBody.safeParse(req.body);
  if (!params.success || !body.success || !uuid.test(params.data.id) || !uuid.test(params.data.itemId)) {
    res.status(400).json({ error: "Invalid checklist update" }); return;
  }
  const [item] = await db.update(checklistTable).set({ is_completed: body.data.is_completed })
    .where(and(eq(checklistTable.id, params.data.itemId), eq(checklistTable.audit_id, params.data.id))).returning();
  if (!item) { res.status(404).json({ error: "Checklist item not found" }); return; }
  res.json(UpdateChecklistItemResponse.parse(item));
  await publish(params.data.id);
});

export default router;
