import { pgTable, text, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { auditsTable } from "./audits";

export const checklistTable = pgTable("checklist_items", {
  id: text("id").primaryKey(),
  audit_id: text("audit_id").notNull().references(() => auditsTable.id, { onDelete: "cascade" }),
  severity: text("severity").notNull(),
  title: text("title").notNull(),
  is_completed: boolean("is_completed").notNull().default(false),
});
export const insertChecklistSchema = createInsertSchema(checklistTable);
export type StoredChecklistItem = typeof checklistTable.$inferSelect;
