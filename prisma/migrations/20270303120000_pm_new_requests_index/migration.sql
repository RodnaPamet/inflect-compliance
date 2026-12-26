-- Islestone module f5: how many requests of a project wait for a decision, which its
-- page now shows. `IntakeRequest_tenantId_projectId_status_createdAt_idx` cannot answer
-- it alone: under row-level security Postgres does not search an index by an enum, so
-- the count read every request the project ever had. An accepted request is kept for
-- good, and 20,000 of them cost 33 ms. This index holds the waiting ones only.
-- `IntakeRepository.countPendingByProject` writes the condition as a literal, which a
-- partial index needs (tests/integration/pm-intake.test.ts).

-- Building it stops writes to the table for as long as it takes to read it once. Behind
-- a long transaction this waits five seconds and fails, rather than queueing every write
-- after it.
SET LOCAL lock_timeout = '5s';

CREATE INDEX "IntakeRequest_waiting" ON "pm"."IntakeRequest"("tenantId", "projectId") WHERE "status" = 'PENDING';
