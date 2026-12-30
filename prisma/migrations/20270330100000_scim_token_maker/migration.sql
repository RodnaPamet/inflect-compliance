-- Who made a directory sync (SCIM) token (owner decision 2026-12-29).
--
-- One nullable column: tokens made before it keep NULL, "not recorded". The
-- token goes on working after its maker leaves, and an administrator is told
-- it is there and should be replaced. No key to "User", as on the other rows
-- that name their maker by id only: an erasure leaves the id. A container of
-- the previous release neither reads nor writes it.
ALTER TABLE "TenantScimToken" ADD COLUMN "createdByUserId" TEXT;
