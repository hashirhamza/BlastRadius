import { pgTable, text, integer, doublePrecision, jsonb, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { auditsTable } from "./audits";

export const stepsTable = pgTable("run_steps", {
  id: text("id").primaryKey(),
  audit_id: text("audit_id").notNull().references(() => auditsTable.id, { onDelete: "cascade" }),
  step_number: integer("step_number").notNull(),
  name: text("name").notNull(),
  layer: text("layer").notNull(),
  status: text("status").notNull().default("pending"),
  duration_ms: doublePrecision("duration_ms").notNull().default(0),
  summary: text("summary").notNull().default("Waiting for previous step"),
  detail_json: jsonb("detail_json").notNull().default({}),
}, (t) => [uniqueIndex("run_step_number_unique").on(t.audit_id, t.step_number)]);
export const insertStepSchema = createInsertSchema(stepsTable);
export type StoredStep = typeof stepsTable.$inferSelect;
