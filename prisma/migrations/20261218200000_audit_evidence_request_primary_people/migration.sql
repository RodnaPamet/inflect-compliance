-- Infleqt Audit 4Ui (#6452): a primary owner among a request's requesters and
-- a primary requestee among its requestees (owner decisions 132-135).
--
-- Whenever a side has anybody, exactly one of them is primary: the first
-- person added unless somebody chooses another, and when the primary leaves
-- the side the next person in order becomes primary. The database holds the
-- whole rule, so every writer (the request form, import, copy-forward, a
-- client manager adding colleagues) keeps it without knowing about it:
--   • a row inserted on a side with no primary becomes the primary;
--   • deleting the primary promotes the earliest remaining row;
--   • a change of primary is checked at commit (deferred), because moving it
--     takes two statements: unset the old one, then set the new one;
--   • a partial unique index refuses a second primary at once.

ALTER TABLE "AuditEvidenceRequestRequester" ADD COLUMN "isPrimary" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AuditEvidenceRequestRequestee" ADD COLUMN "isPrimary" BOOLEAN NOT NULL DEFAULT false;

-- Every request already has its sides: the earliest person on each is primary.
UPDATE "AuditEvidenceRequestRequester" p SET "isPrimary" = true
 WHERE p."id" = (
     SELECT q."id" FROM "AuditEvidenceRequestRequester" q
      WHERE q."tenantId" = p."tenantId" AND q."requestId" = p."requestId"
      ORDER BY q."createdAt", q."id" LIMIT 1);
UPDATE "AuditEvidenceRequestRequestee" p SET "isPrimary" = true
 WHERE p."id" = (
     SELECT q."id" FROM "AuditEvidenceRequestRequestee" q
      WHERE q."tenantId" = p."tenantId" AND q."requestId" = p."requestId"
      ORDER BY q."createdAt", q."id" LIMIT 1);

CREATE UNIQUE INDEX "AuditEvidenceRequestRequester_one_primary"
    ON "AuditEvidenceRequestRequester" ("tenantId", "requestId") WHERE "isPrimary";
CREATE UNIQUE INDEX "AuditEvidenceRequestRequestee_one_primary"
    ON "AuditEvidenceRequestRequestee" ("tenantId", "requestId") WHERE "isPrimary";

-- ─── A row added to a side with no primary becomes it ───────────────
-- A row-level BEFORE trigger sees the rows an earlier row of the same
-- statement inserted, so the first of a batch is the one made primary.
CREATE OR REPLACE FUNCTION audit_evidence_request_primary_default() RETURNS trigger AS $$
DECLARE
    has_primary BOOLEAN;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('evidence-request-people:' || NEW."requestId"));
    IF TG_TABLE_NAME = 'AuditEvidenceRequestRequester' THEN
        SELECT EXISTS (SELECT 1 FROM "AuditEvidenceRequestRequester"
                        WHERE "tenantId" = NEW."tenantId" AND "requestId" = NEW."requestId" AND "isPrimary")
          INTO has_primary;
    ELSE
        SELECT EXISTS (SELECT 1 FROM "AuditEvidenceRequestRequestee"
                        WHERE "tenantId" = NEW."tenantId" AND "requestId" = NEW."requestId" AND "isPrimary")
          INTO has_primary;
    END IF;
    IF NOT has_primary THEN
        NEW."isPrimary" := true;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_evidence_request_requester_primary_default ON "AuditEvidenceRequestRequester";
CREATE TRIGGER audit_evidence_request_requester_primary_default
    BEFORE INSERT ON "AuditEvidenceRequestRequester"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_primary_default();

DROP TRIGGER IF EXISTS audit_evidence_request_requestee_primary_default ON "AuditEvidenceRequestRequestee";
CREATE TRIGGER audit_evidence_request_requestee_primary_default
    BEFORE INSERT ON "AuditEvidenceRequestRequestee"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_primary_default();

-- ─── Removing the primary makes the next person in order primary ────
-- Row-level AFTER triggers run once the whole statement has deleted, so a
-- request's cascade (which removes every row of the side) promotes nobody.
CREATE OR REPLACE FUNCTION audit_evidence_request_primary_promote() RETURNS trigger AS $$
BEGIN
    IF NOT OLD."isPrimary" THEN
        RETURN NULL;
    END IF;
    IF TG_TABLE_NAME = 'AuditEvidenceRequestRequester' THEN
        UPDATE "AuditEvidenceRequestRequester" SET "isPrimary" = true
         WHERE "id" = (SELECT "id" FROM "AuditEvidenceRequestRequester"
                        WHERE "tenantId" = OLD."tenantId" AND "requestId" = OLD."requestId"
                        ORDER BY "createdAt", "id" LIMIT 1)
           AND NOT EXISTS (SELECT 1 FROM "AuditEvidenceRequestRequester"
                            WHERE "tenantId" = OLD."tenantId" AND "requestId" = OLD."requestId" AND "isPrimary");
    ELSE
        UPDATE "AuditEvidenceRequestRequestee" SET "isPrimary" = true
         WHERE "id" = (SELECT "id" FROM "AuditEvidenceRequestRequestee"
                        WHERE "tenantId" = OLD."tenantId" AND "requestId" = OLD."requestId"
                        ORDER BY "createdAt", "id" LIMIT 1)
           AND NOT EXISTS (SELECT 1 FROM "AuditEvidenceRequestRequestee"
                            WHERE "tenantId" = OLD."tenantId" AND "requestId" = OLD."requestId" AND "isPrimary");
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_evidence_request_requester_primary_promote ON "AuditEvidenceRequestRequester";
CREATE TRIGGER audit_evidence_request_requester_primary_promote
    AFTER DELETE ON "AuditEvidenceRequestRequester"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_primary_promote();

DROP TRIGGER IF EXISTS audit_evidence_request_requestee_primary_promote ON "AuditEvidenceRequestRequestee";
CREATE TRIGGER audit_evidence_request_requestee_primary_promote
    AFTER DELETE ON "AuditEvidenceRequestRequestee"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_primary_promote();

-- ─── A change of primary never leaves a side without one ────────────
CREATE OR REPLACE FUNCTION audit_evidence_request_primary_check() RETURNS trigger AS $$
DECLARE
    people INT;
    primaries INT;
BEGIN
    IF TG_TABLE_NAME = 'AuditEvidenceRequestRequester' THEN
        SELECT count(*), count(*) FILTER (WHERE "isPrimary") INTO people, primaries
          FROM "AuditEvidenceRequestRequester"
         WHERE "tenantId" = NEW."tenantId" AND "requestId" = NEW."requestId";
    ELSE
        SELECT count(*), count(*) FILTER (WHERE "isPrimary") INTO people, primaries
          FROM "AuditEvidenceRequestRequestee"
         WHERE "tenantId" = NEW."tenantId" AND "requestId" = NEW."requestId";
    END IF;
    IF people > 0 AND primaries <> 1 THEN
        RAISE EXCEPTION 'EVIDENCE_REQUEST_PRIMARY: each side of a request with people on it has exactly one primary'
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_evidence_request_requester_primary_check ON "AuditEvidenceRequestRequester";
CREATE CONSTRAINT TRIGGER audit_evidence_request_requester_primary_check
    AFTER UPDATE OF "isPrimary" ON "AuditEvidenceRequestRequester"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_primary_check();

DROP TRIGGER IF EXISTS audit_evidence_request_requestee_primary_check ON "AuditEvidenceRequestRequestee";
CREATE CONSTRAINT TRIGGER audit_evidence_request_requestee_primary_check
    AFTER UPDATE OF "isPrimary" ON "AuditEvidenceRequestRequestee"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_primary_check();
