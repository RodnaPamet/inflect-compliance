-- What was given to a membership ends with it.
--
-- Restricted access, a line of defence and a role within a module are given to
-- one member by a person allowed to give them. Ending a membership now clears
-- all three in the same transaction (usecases/membership-standing.ts). This
-- clears them once from every membership that ended before that, so that the
-- person comes back with what the invitation or the directory says.
--
-- Only memberships that are not ACTIVE. Running it again changes nothing.

DELETE FROM "TenantModuleRole" r
 USING "TenantMembership" m
 WHERE m."tenantId" = r."tenantId"
   AND m."userId" = r."userId"
   AND m."status" <> 'ACTIVE';

-- The last term leaves out a row that carries a custom role on a role that may
-- not carry one. The CHECK TenantMembership_built_in_scope_role_no_custom_role
-- was added NOT VALID, and such a row refuses every update but the one that
-- clears the custom role. Its restricted access and line of defence are cleared
-- when the membership is brought back.
UPDATE "TenantMembership"
   SET "restrictedAccess" = '{}',
       "lineOfDefence" = NULL
 WHERE "status" <> 'ACTIVE'
   AND (cardinality("restrictedAccess") > 0 OR "lineOfDefence" IS NOT NULL)
   AND NOT ("customRoleId" IS NOT NULL AND "role" IN ('OWNER', 'AI_ADMIN', 'EXTERNAL_AUDITOR', 'CLIENT'));
