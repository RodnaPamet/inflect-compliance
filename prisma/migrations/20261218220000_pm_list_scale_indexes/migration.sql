-- The PM module's cross-project list indexes (Islestone module A2b; Islestone's
-- migration 20261213120000_list_scale_indexes, its Hardening H2a, same
-- licensor). The work-item list reads the workspace's items in manual order,
-- a person's items in manual order and the items by due date across
-- projects; without these, each walks the workspace and sorts it. Islestone's
-- plan checks found each missing at 10k items.
CREATE INDEX "WorkItem_tenantId_sortKey_id_idx" ON "pm"."WorkItem"("tenantId", "sortKey", "id");
CREATE INDEX "WorkItem_tenantId_assigneeId_sortKey_id_idx" ON "pm"."WorkItem"("tenantId", "assigneeId", "sortKey", "id");
CREATE INDEX "WorkItem_tenantId_dueDate_id_idx" ON "pm"."WorkItem"("tenantId", "dueDate", "id");
