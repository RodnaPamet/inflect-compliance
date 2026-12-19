-- Inflect Business P12.1c: a named seat per person per module, per
-- organization (owner decision 2026-12-19). A seat is RESERVED for a pending
-- invitation, CLAIMED by the person it names, and RELEASED for good.
--
-- Additive only: one enum, one table, one function, one audit action. A
-- module whose subscriptions buy no finite number of seats (self-hosted, or
-- a subscription with no seat count) needs no seat, so no workspace's access
-- moves until an organization holds a finite subscription; the module
-- release flags hold every module back in production anyway.

CREATE TYPE "ModuleSeatState" AS ENUM ('RESERVED', 'CLAIMED', 'RELEASED');

ALTER TYPE "OrgAuditAction" ADD VALUE IF NOT EXISTS 'ORG_MODULE_SEAT_CHANGED';

-- ═══════════════════════════════════════════════════════════════════
-- OrganizationModuleSeat (organization-scoped, no tenantId)
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE "OrganizationModuleSeat" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "module" "GrantedModule" NOT NULL,
    "state" "ModuleSeatState" NOT NULL,
    "userId" TEXT,
    "inviteId" TEXT,
    "reservedUntil" TIMESTAMP(3),
    "claimedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "releaseCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrganizationModuleSeat_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OrganizationModuleSeat_organizationId_module_state_idx"
    ON "OrganizationModuleSeat"("organizationId", "module", "state");
CREATE INDEX "OrganizationModuleSeat_userId_idx" ON "OrganizationModuleSeat"("userId");
CREATE INDEX "OrganizationModuleSeat_inviteId_idx" ON "OrganizationModuleSeat"("inviteId");
ALTER TABLE "OrganizationModuleSeat" ADD CONSTRAINT "OrganizationModuleSeat_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrganizationModuleSeat" ADD CONSTRAINT "OrganizationModuleSeat_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One live seat per person per module, and one reservation per invitation
-- per module, in an organization.
CREATE UNIQUE INDEX "OrganizationModuleSeat_one_live_seat_per_person"
    ON "OrganizationModuleSeat"("organizationId", "module", "userId")
    WHERE "state" IN ('RESERVED', 'CLAIMED') AND "userId" IS NOT NULL;
CREATE UNIQUE INDEX "OrganizationModuleSeat_one_reservation_per_invite"
    ON "OrganizationModuleSeat"("organizationId", "module", "inviteId")
    WHERE "state" = 'RESERVED';

-- Each state carries exactly the facts it is judged by.
ALTER TABLE "OrganizationModuleSeat" ADD CONSTRAINT "OrganizationModuleSeat_state_shape"
    CHECK (
        ("state" <> 'RESERVED' OR (
            "userId" IS NULL AND "inviteId" IS NOT NULL AND "reservedUntil" IS NOT NULL AND "claimedAt" IS NULL))
        AND ("state" <> 'CLAIMED' OR ("userId" IS NOT NULL AND "claimedAt" IS NOT NULL))
        AND (("state" = 'RELEASED') = ("releasedAt" IS NOT NULL))
        AND (("state" = 'RELEASED') = ("releaseCode" IS NOT NULL))
        AND ("userId" IS NOT NULL OR "inviteId" IS NOT NULL)
    );
ALTER TABLE "OrganizationModuleSeat" ADD CONSTRAINT "OrganizationModuleSeat_release_code_known"
    CHECK ("releaseCode" IS NULL OR "releaseCode" IN (
        'INVITE_CLOSED', 'INVITE_REVOKED', 'INVITE_REPLACED',
        'HOLDER_LEFT', 'RELEASED_BY_ADMIN', 'ALREADY_SEATED'));

-- A seat only moves forward: RESERVED to CLAIMED or RELEASED, CLAIMED to
-- RELEASED, and a RELEASED seat never changes. What it is for (organization,
-- module, invitation, reservation window) never changes, and the person it
-- names is set once, when it is claimed.
CREATE OR REPLACE FUNCTION organization_module_seat_forward_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
       OR NEW."module" IS DISTINCT FROM OLD."module"
       OR NEW."inviteId" IS DISTINCT FROM OLD."inviteId"
       OR NEW."reservedUntil" IS DISTINCT FROM OLD."reservedUntil"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'MODULE_SEAT_IDENTITY_FROZEN: a seat keeps its organization, module and invitation';
    END IF;
    IF OLD."state" = 'RELEASED' THEN
        RAISE EXCEPTION 'MODULE_SEAT_RELEASED_IS_FINAL: a released seat never changes';
    END IF;
    IF OLD."state" = 'CLAIMED' AND NEW."state" <> 'RELEASED' THEN
        RAISE EXCEPTION 'MODULE_SEAT_FORWARD_ONLY: a claimed seat can only be released';
    END IF;
    IF OLD."state" = 'CLAIMED' AND (
        NEW."userId" IS DISTINCT FROM OLD."userId" OR NEW."claimedAt" IS DISTINCT FROM OLD."claimedAt") THEN
        RAISE EXCEPTION 'MODULE_SEAT_HOLDER_FROZEN: a claimed seat keeps its holder';
    END IF;
    IF OLD."state" = 'RESERVED' AND NEW."state" = 'RELEASED' AND NEW."userId" IS NOT NULL THEN
        RAISE EXCEPTION 'MODULE_SEAT_FORWARD_ONLY: a reservation is released without naming anybody';
    END IF;
    IF OLD."state" = 'RESERVED' AND NEW."state" = 'RESERVED' THEN
        RAISE EXCEPTION 'MODULE_SEAT_FORWARD_ONLY: a reservation is claimed or released, never rewritten';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER organization_module_seat_forward_only
    BEFORE UPDATE ON "OrganizationModuleSeat"
    FOR EACH ROW EXECUTE FUNCTION organization_module_seat_forward_only();

GRANT SELECT, INSERT, UPDATE ON "OrganizationModuleSeat" TO app_user;
REVOKE DELETE ON "OrganizationModuleSeat" FROM app_user;

-- ═══════════════════════════════════════════════════════════════════
-- organization_module_seat_count(): the one count of an organization's live
-- seats for a module, taken under the seat lock and after the sweep.
-- ═══════════════════════════════════════════════════════════════════
--
-- Every write of a seat calls this FIRST in its transaction
-- (src/app-layer/usecases/module-seats.ts). It:
--
--   1. takes the per-organization, per-module advisory lock, held until the
--      caller's transaction ends, so two invitations or two assignments can
--      never both see the last free seat;
--   2. releases the seats that no longer stand: a claimed seat whose holder
--      has no ACTIVE membership (an External auditor's or a Client's does not
--      count) in a live workspace of the organization (HOLDER_LEFT), and a
--      reservation whose window has passed, whose invitation was revoked,
--      deleted or moved out of the organization, or was accepted more than
--      an hour ago without the seat being claimed (INVITE_CLOSED);
--   3. returns the number of seats still RESERVED or CLAIMED.
--
-- SECURITY DEFINER so the sweep reads the memberships and invitations of
-- every workspace of the organization, not only the caller's own: an
-- invitation is written as app_user under one workspace's row policies. It
-- returns a count and writes only seat rows of the organization it is asked
-- about, and an app_user caller must be in a workspace of that organization.
CREATE OR REPLACE FUNCTION organization_module_seat_count(p_org TEXT, p_module TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_module "GrantedModule";
    v_tenant TEXT;
    v_live   INTEGER;
BEGIN
    IF p_org IS NULL OR p_module IS NULL THEN
        RAISE EXCEPTION 'MODULE_SEAT_COUNT_ARGUMENTS: an organization and a module are required';
    END IF;
    v_module := p_module::"GrantedModule";
    IF current_setting('role', true) = 'app_user' THEN
        v_tenant := nullif(current_setting('app.tenant_id', true), '');
        IF v_tenant IS NULL OR NOT EXISTS (
            SELECT 1 FROM "Tenant" WHERE "id" = v_tenant AND "organizationId" = p_org AND "deletedAt" IS NULL
        ) THEN
            RAISE EXCEPTION 'MODULE_SEAT_NOT_THIS_ORGANIZATION: the workspace in context is not in this organization';
        END IF;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('org-module-seat:' || p_org || ':' || p_module));

    UPDATE "OrganizationModuleSeat" s
       SET "state" = 'RELEASED', "releasedAt" = now(), "releaseCode" = 'HOLDER_LEFT'
     WHERE s."organizationId" = p_org AND s."module" = v_module AND s."state" = 'CLAIMED'
       AND NOT EXISTS (
           SELECT 1 FROM "TenantMembership" m JOIN "Tenant" t ON t."id" = m."tenantId"
            WHERE m."userId" = s."userId" AND m."status" = 'ACTIVE'
              AND m."role" NOT IN ('EXTERNAL_AUDITOR', 'CLIENT')
              AND t."organizationId" = p_org AND t."deletedAt" IS NULL);

    UPDATE "OrganizationModuleSeat" s
       SET "state" = 'RELEASED', "releasedAt" = now(), "releaseCode" = 'INVITE_CLOSED'
     WHERE s."organizationId" = p_org AND s."module" = v_module AND s."state" = 'RESERVED'
       AND (s."reservedUntil" <= now() OR NOT EXISTS (
           SELECT 1 FROM "TenantInvite" i JOIN "Tenant" t ON t."id" = i."tenantId"
            WHERE i."id" = s."inviteId" AND i."revokedAt" IS NULL AND i."expiresAt" > now()
              AND (i."acceptedAt" IS NULL OR i."acceptedAt" > now() - interval '1 hour')
              AND t."organizationId" = p_org AND t."deletedAt" IS NULL));

    SELECT count(*) INTO v_live
      FROM "OrganizationModuleSeat"
     WHERE "organizationId" = p_org AND "module" = v_module AND "state" IN ('RESERVED', 'CLAIMED');
    RETURN v_live;
END;
$$;

REVOKE ALL ON FUNCTION organization_module_seat_count(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organization_module_seat_count(TEXT, TEXT) TO app_user;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc
         WHERE proname = 'organization_module_seat_count'
           AND pronamespace = 'public'::regnamespace
           AND prosecdef
    ) THEN
        RAISE EXCEPTION 'P12.1c: organization_module_seat_count must be SECURITY DEFINER';
    END IF;
END $$;
