-- The sandbox lease carries the gateway's CANONICAL NAME, not only its id
-- (#6207, following #6204).
--
-- `OpenShellSandboxLease.sandboxId` was documented as "what a delete call
-- takes". Measured against the live 0.1.10 gateway on 2026-12-09, it is not:
-- `ObjectMeta` carries an id AND a name, they are different values, and the
-- gateway resolves only the name. One sandbox was name `unbeatable-whitefly`,
-- id `9c5cb950-…`; a get by name FOUND it and a get by id did not. A deleter
-- wired to this table's id would therefore have no-opped on every sandbox and
-- leaked every container, which is what the transport itself did until #6206.
--
-- So the row keeps both, on #6204's rule: the NAME is what a gateway call
-- resolves, the ID is what a record names — this row, a decision row, an
-- execution — so a leak stays correlatable across those surfaces.
--
-- NOT NULL WITH NO DEFAULT, AND THAT IS THE SAFE CHOICE HERE. The table was
-- empty when this ran (measured: SELECT count(*) = 0 in production,
-- 2026-12-10), so no row needs a backfill and none is invented. A nullable
-- column would have encoded exactly the state this column exists to end: a
-- lease nobody can delete, indistinguishable from one that is fine.
--
-- Unique on its own axis beside the existing unique on `sandboxId`: the gateway
-- makes both identifiers unique, and a second lease claiming one sandbox under
-- either of them is the double-open `openSandboxLease`'s idempotency depends on
-- refusing.

ALTER TABLE "OpenShellSandboxLease" ADD COLUMN "sandboxName" TEXT NOT NULL;

CREATE UNIQUE INDEX "OpenShellSandboxLease_sandboxName_key"
    ON "OpenShellSandboxLease"("sandboxName");
