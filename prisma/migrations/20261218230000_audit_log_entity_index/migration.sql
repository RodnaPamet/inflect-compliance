-- The audit trail's entity index (decision 846): the Islestone module's item
-- Activity reads an item's entries by (tenantId, entityId) newest first.
--
-- IF NOT EXISTS, because production builds it first with CONCURRENTLY through
-- `VM apply` -> audit-entity-index (deploy/vm-apply/remote.sh): a migration
-- runs in a transaction and cannot, and a plain CREATE INDEX on AuditLog
-- blocks every audited write in the product while it builds. On a database
-- where the action has not run (CI, a fresh install), this builds it here.
CREATE INDEX IF NOT EXISTS "AuditLog_tenantId_entityId_createdAt_idx" ON "AuditLog"("tenantId", "entityId", "createdAt");
