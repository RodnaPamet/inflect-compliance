-- A poor skill of a module is counted and braked (Islestone module, plan of phase 9, H7).
--
--   1. ModuleSkillPause: one row each time a workspace's daily pass stopped a skill of a
--      module, because people there refused most of what it proposed, and who let it
--      propose again.
--   2. AgentProposal.overtaken: written with a refusal, true where nobody could have
--      approved it any more. That is no word on the skill, so the count leaves it out.
--
-- Additive. A build before this one reads and writes none of it, and a proposal that it
-- refused keeps NULL: it did not ask how the record stood, so the count leaves that out too.

ALTER TABLE "AgentProposal" ADD COLUMN "overtaken" BOOLEAN;

-- CreateTable
CREATE TABLE "ModuleSkillPause" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "module" "GrantedModule" NOT NULL,
    "skill" TEXT NOT NULL,
    "pausedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided" INTEGER NOT NULL,
    "refused" INTEGER NOT NULL,
    "liftedAt" TIMESTAMP(3),
    "liftedByUserId" TEXT,

    CONSTRAINT "ModuleSkillPause_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ModuleSkillPause_tenantId_liftedAt_idx" ON "ModuleSkillPause"("tenantId", "liftedAt");

-- AddForeignKey
ALTER TABLE "ModuleSkillPause" ADD CONSTRAINT "ModuleSkillPause_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A skill is paused once at a time, whoever pauses it.
CREATE UNIQUE INDEX "ModuleSkillPause_open" ON "ModuleSkillPause"("tenantId", "module", "skill")
    WHERE "liftedAt" IS NULL;

-- A proposing action (`work_item`) or a module's question (`pm-status-report`), and
-- lifted by somebody.
ALTER TABLE "ModuleSkillPause" ADD CONSTRAINT "ModuleSkillPause_skill" CHECK ("skill" ~ '^[a-z][a-z0-9_-]{0,79}$');
ALTER TABLE "ModuleSkillPause" ADD CONSTRAINT "ModuleSkillPause_lifted" CHECK (("liftedAt" IS NULL) = ("liftedByUserId" IS NULL));

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ModuleSkillPause" TO app_user;
    END IF;
END
$$;

-- ─── Row-level security ───────────────────────────────────────────
ALTER TABLE "ModuleSkillPause" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ModuleSkillPause" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ModuleSkillPause";
CREATE POLICY tenant_isolation ON "ModuleSkillPause"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "ModuleSkillPause";
CREATE POLICY tenant_isolation_insert ON "ModuleSkillPause"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "ModuleSkillPause";
CREATE POLICY superuser_bypass ON "ModuleSkillPause"
    USING (current_setting('role') != 'app_user');
