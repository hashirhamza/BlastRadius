import { pgTable, text, doublePrecision, integer, jsonb, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

export const auditsTable = pgTable("audits", {
  id: text("id").primaryKey(),
  owner_id: text("owner_id").notNull(),
  target_name: text("target_name").notNull(),
  source_type: text("source_type").notNull(),
  blast_score: doublePrecision("blast_score").notNull().default(0),
  status: text("status").notNull().default("running"),
  total_duration_ms: doublePrecision("total_duration_ms").notNull().default(0),
  findings_json: jsonb("findings_json").notNull().default([]),
  package_count: integer("package_count").notNull().default(0),
  coverage: text("coverage").notNull().default("Audit in progress"),
  failure_mode: text("failure_mode").notNull().default("none"),
  error: text("error"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const insertAuditSchema = createInsertSchema(auditsTable);
export type StoredAudit = typeof auditsTable.$inferSelect;
