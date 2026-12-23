-- One verified receipt is one row in a workspace.
--
-- `signatureDigest` is the SHA-256 (hex) of the receipt's 64 signature bytes,
-- so one receipt has one digest whatever case or encoding its text came in. It
-- is set on VERIFIED rows only: an unverified row is a claim nobody checked, and
-- must not take a genuine receipt's place.
--
-- Additive: nullable, and NULLs are distinct, so a container built before the
-- column keeps writing and no stored row can fail the index.
ALTER TABLE "AgentActionReceipt" ADD COLUMN "signatureDigest" TEXT;

-- Fill it for the EARLIEST stored row of each verified receipt whose signature
-- is stored as hex, which is what the mediator sends. A later copy keeps NULL:
-- it is evidence already counted and linked to the audit trail, so nothing is
-- deleted or rewritten here. A signature stored as base64 is left NULL.
UPDATE "AgentActionReceipt" AS r
   SET "signatureDigest" = f.digest
  FROM (
        SELECT DISTINCT ON (s."tenantId", s.digest) s."id", s.digest
          FROM (
                SELECT "id", "tenantId", "createdAt",
                       encode(sha256(decode(regexp_replace("signature", '^ed25519:', ''), 'hex')), 'hex') AS digest
                  FROM (
                        SELECT "id", "tenantId", "createdAt", "signature"
                          FROM "AgentActionReceipt"
                         WHERE "verified" AND "signature" ~ '^(ed25519:)?[0-9a-fA-F]{128}$'
                         OFFSET 0
                       ) AS hex_rows
               ) AS s
         ORDER BY s."tenantId", s.digest, s."createdAt" ASC, s."id" ASC
       ) AS f
 WHERE r."id" = f."id";

CREATE UNIQUE INDEX "AgentActionReceipt_tenantId_signatureDigest_key"
    ON "AgentActionReceipt" ("tenantId", "signatureDigest");

ALTER TABLE "AgentActionReceipt"
    ADD CONSTRAINT "AgentActionReceipt_signature_digest_verified"
    CHECK ("signatureDigest" IS NULL OR "verified");
