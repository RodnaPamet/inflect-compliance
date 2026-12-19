-- A code sandbox's lease (agent code execution, Step 2,
-- docs/agent-code-execution-design.md).
--
-- A run's code sandbox attaches NO credential provider: model-written code has
-- no network and holds no credential (D-CX-2). So `providerName` becomes
-- nullable, and a CHECK says exactly which lease may omit it: a code
-- sandbox's, and no other. A collector lease without a provider is refused, as
-- the NOT NULL refused it before.
--
-- `runId` names the run that owns a code sandbox. It is how the session finds
-- an earlier segment's sandbox (a retried segment never reuses it) and how the
-- daily reconciliation finds a sandbox whose run has stopped. NO foreign key,
-- on the table's own rule: a lease lives exactly as long as its sandbox, and a
-- cascade from a run would delete the row for a sandbox that still exists. The
-- CHECK pairs it with the code owner both ways, so a collector lease never
-- carries one and a code lease always does. Unique: one live code sandbox per
-- run, held by the database (NULLs are distinct, so collector rows are not
-- affected).
--
-- READERS BEFORE WRITERS. A Prisma client generated before this migration
-- types `providerName` as non-null and would fail to read a NULL. No writer of
-- a NULL is reachable in this deploy: the only one is the code session, and
-- nothing reaches it from any engine until Step 3 wires it and Step 6 turns
-- the brake. Every container that can read a NULL is therefore running this
-- build's client before the first NULL is written. No enum value is added.
--
-- The CHECK validates on the existing rows: every one is a collector lease,
-- with a provider and no run, which it admits.

ALTER TABLE "OpenShellSandboxLease" ALTER COLUMN "providerName" DROP NOT NULL;

ALTER TABLE "OpenShellSandboxLease" ADD COLUMN "runId" TEXT;

CREATE UNIQUE INDEX "OpenShellSandboxLease_runId_key"
    ON "OpenShellSandboxLease"("runId");

ALTER TABLE "OpenShellSandboxLease" ADD CONSTRAINT "OpenShellSandboxLease_code_sandbox_shape" CHECK (
    ("ownerJob" = 'agent-code-execution') = ("runId" IS NOT NULL)
    AND ("ownerJob" = 'agent-code-execution') = ("providerName" IS NULL)
);
