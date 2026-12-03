import { EventEmitter } from "node:events";
import { db, auditsTable, stepsTable, checklistTable } from "@workspace/db";
import { eq, asc, desc } from "drizzle-orm";
import { GetAuditResponse } from "@workspace/api-zod";

export type Audit = ReturnType<typeof GetAuditResponse.parse>;
export type Finding = Audit["findings_json"][number];
export const updates = new EventEmitter();
updates.setMaxListeners(100);

export async function getAudit(id: string): Promise<Audit | null> {
  const [audit] = await db.select().from(auditsTable).where(eq(auditsTable.id, id));
  if (!audit) return null;
  const [steps, checklist] = await Promise.all([
    db.select().from(stepsTable).where(eq(stepsTable.audit_id, id)).orderBy(asc(stepsTable.step_number)),
    db.select().from(checklistTable).where(eq(checklistTable.audit_id, id)).orderBy(asc(checklistTable.id)),
  ]);
  return GetAuditResponse.parse({ ...audit, created_at: audit.created_at.toISOString(), steps, checklist });
}

export async function listAudits(owner: string) {
  const rows = await db.select({ id: auditsTable.id }).from(auditsTable)
    .where(eq(auditsTable.owner_id, owner)).orderBy(desc(auditsTable.created_at)).limit(50);
  return (await Promise.all(rows.map((r) => getAudit(r.id)))).filter((a): a is Audit => a !== null);
}

export async function publish(id: string) {
  const audit = await getAudit(id);
  if (audit) updates.emit(id, audit);
}
