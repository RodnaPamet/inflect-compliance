-- Islestone module A20b: an index-only path for Time totals' window (Islestone's
-- migration 20270115120000_time_entry_covering_index, same licensor; its owner
-- decision 547), in the `pm` schema. It carries every column the totals, the
-- group count and the grouping read beside the date, so a quarter's totals never
-- visit the table.
--
-- Islestone's five read columns are INCLUDE columns, which Prisma cannot declare;
-- here they are key columns, so the schema declares the index as it is and the
-- drift check needs no exception. The window's date range is the one index
-- condition either way.

-- CreateIndex
CREATE INDEX "TimeEntry_window_totals_idx" ON "pm"."TimeEntry"("tenantId", "workDate", "projectId", "userId", "workItemId", "minutes", "billable");
