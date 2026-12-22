-- A membership records whether the person joined of their own accord.
--
-- Some acts of a workspace's administrator reach a person everywhere: signing
-- them out of every workspace, writing their global display name, reading
-- their data-subject requests. Those acts now ask whether the person agreed to
-- belong to that workspace (src/lib/auth/membership-agreement.ts), and
-- "acceptedAt" is where the answer is kept. NULL means no agreement is on
-- record, so a writer that does not set it grants nothing.
--
-- EXISTING ROWS COUNT AS AGREED, so nothing changes for today's members. The
-- value comes from a column default that is dropped again at once: Postgres
-- stores it for the rows already there without rewriting them, firing a
-- trigger or re-checking a constraint, which an UPDATE would do (a row left by
-- "TenantMembership_built_in_scope_role_no_custom_role", NOT VALID, refuses
-- every UPDATE). They carry the time of this migration, not of their joining.
-- A row the previous release writes while both run has no value and reads as
-- not agreed.

-- The workspace that recorded a data-subject request. A plain id with no
-- foreign key: the request outlives the workspace, as evidence.
--
-- Requests recorded before this column take it from the audit row their
-- recording wrote, so a workspace keeps the requests it took when a member's
-- agreement is later withdrawn (an account claimed by the owner of its
-- address). First in the file, so the audit trail is read before the
-- membership tables are locked.
ALTER TABLE "DataSubjectRequest" ADD COLUMN "recordedInTenantId" TEXT;
UPDATE "DataSubjectRequest" r
   SET "recordedInTenantId" = a."tenantId"
  FROM "AuditLog" a
 WHERE a."entity" = 'DataSubjectRequest'
   AND a."action" = 'DSAR_REQUESTED'
   AND a."entityId" = r."id"
   AND r."recordedInTenantId" IS NULL;

ALTER TABLE "TenantMembership" ADD COLUMN "acceptedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "TenantMembership" ALTER COLUMN "acceptedAt" DROP DEFAULT;

-- An organization's administrators are given a membership in each of its
-- workspaces. Those rows take the agreement of the organization membership.
ALTER TABLE "OrgMembership" ADD COLUMN "acceptedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "OrgMembership" ALTER COLUMN "acceptedAt" DROP DEFAULT;

-- An invitation the workspace's identity provider asked for. Its id is the
-- SCIM resource id of the person it invites, before and after they accept.
ALTER TABLE "TenantInvite" ADD COLUMN "scimProvisionedAt" TIMESTAMP(3);

-- A workspace sees a request of one of its ACTIVE members when that member
-- agreed to belong to it, or when the request was recorded there. The same
-- statement as scopedToTenantMembers() in dsar-register.ts. The qualified
-- "DataSubjectRequest"."userId" is load-bearing: a bare "userId" inside the
-- subquery would name TenantMembership's own column and match every row.
DROP POLICY IF EXISTS tenant_isolation ON "DataSubjectRequest";
CREATE POLICY tenant_isolation ON "DataSubjectRequest"
    USING (
        EXISTS (
            SELECT 1 FROM "TenantMembership" m
            WHERE m."userId"   = "DataSubjectRequest"."userId"
              AND m."tenantId" = current_setting('app.tenant_id', true)::text
              AND m."status"   = 'ACTIVE'
              AND (
                  m."acceptedAt" IS NOT NULL
                  OR "DataSubjectRequest"."recordedInTenantId" = m."tenantId"
              )
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM "TenantMembership" m
            WHERE m."userId"   = "DataSubjectRequest"."userId"
              AND m."tenantId" = current_setting('app.tenant_id', true)::text
              AND m."status"   = 'ACTIVE'
              AND (
                  m."acceptedAt" IS NOT NULL
                  OR "DataSubjectRequest"."recordedInTenantId" = m."tenantId"
              )
        )
    );
