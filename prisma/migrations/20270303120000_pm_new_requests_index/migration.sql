-- Islestone module f5: how many requests of a project wait for a decision, which its
-- page now shows. `IntakeRequest_tenantId_projectId_status_createdAt_idx` cannot answer
-- it alone: under row-level security Postgres does not search an index by an enum, so
-- the count read every request the project ever had. An accepted request is kept for
-- good, and 20,000 of them cost 33 ms. This index holds the waiting ones only.
-- `IntakeRepository.countPendingByProject` writes the condition as a literal, which a
-- partial index needs (tests/integration/pm-intake.test.ts).

-- The build reads the table once and holds off new requests for that long. It waits for
-- its lock without a limit: a migration that gives up is recorded as failed, and the
-- application then does not start until somebody repairs it by hand.
CREATE INDEX "IntakeRequest_waiting" ON "pm"."IntakeRequest"("tenantId", "projectId") WHERE "status" = 'PENDING';
