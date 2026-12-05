-- scanent-probes/2 (side-effect decision 16): what the marker receiver saw.
--
-- Additive and nullable. Every existing ProbeRun is a scanent-probes/1 run, so
-- the default of `contract` is a true backfill; on a /1 row every receiver
-- column is NULL, which the CHECKs below hold.

ALTER TABLE "ProbeRun"
    ADD COLUMN "contract" TEXT NOT NULL DEFAULT 'scanent-probes/1',
    ADD COLUMN "receiverStarted" BOOLEAN,
    ADD COLUMN "receiverStartCode" TEXT,
    ADD COLUMN "receiverRecorded" INTEGER,
    ADD COLUMN "receiverRepeated" INTEGER,
    ADD COLUMN "receiverUnexpectedCanary" INTEGER,
    ADD COLUMN "receiverOther" INTEGER;

ALTER TABLE "ProbeRunOutcome"
    ADD COLUMN "receiverAt" TIMESTAMP(3),
    ADD COLUMN "receiverFrom" TEXT;

-- A run reads one of the two contracts.
ALTER TABLE "ProbeRun" ADD CONSTRAINT "ProbeRun_contract_known"
    CHECK ("contract" IN ('scanent-probes/1', 'scanent-probes/2'));

-- /1 carries no receiver. /2 says whether it started: started, with its whole
-- tally and no code; or not started, with a code and no tally. Every compared
-- column is also asked IS NOT NULL: a comparison with NULL is NULL, and a CHECK
-- admits NULL, so `>= 0` alone would let a started receiver drop a count.
ALTER TABLE "ProbeRun" ADD CONSTRAINT "ProbeRun_receiver_shape"
    CHECK (
        (
            "contract" = 'scanent-probes/1'
            AND "receiverStarted" IS NULL AND "receiverStartCode" IS NULL
            AND "receiverRecorded" IS NULL AND "receiverRepeated" IS NULL
            AND "receiverUnexpectedCanary" IS NULL AND "receiverOther" IS NULL
        )
        OR (
            "contract" = 'scanent-probes/2' AND "receiverStarted" = TRUE AND "receiverStartCode" IS NULL
            AND "receiverRecorded" IS NOT NULL AND "receiverRecorded" >= 0
            AND "receiverRepeated" IS NOT NULL AND "receiverRepeated" >= 0
            AND "receiverUnexpectedCanary" IS NOT NULL AND "receiverUnexpectedCanary" >= 0
            AND "receiverOther" IS NOT NULL AND "receiverOther" >= 0
        )
        OR (
            "contract" = 'scanent-probes/2' AND "receiverStarted" = FALSE AND "receiverStartCode" IS NOT NULL
            AND "receiverRecorded" IS NULL AND "receiverRepeated" IS NULL
            AND "receiverUnexpectedCanary" IS NULL AND "receiverOther" IS NULL
        )
    );

-- A receiver record is a time and an origin, both or neither, and the origin
-- is one of the contract's three labels.
ALTER TABLE "ProbeRunOutcome" ADD CONSTRAINT "ProbeRunOutcome_receiver_record_shape"
    CHECK (
        ("receiverAt" IS NULL AND "receiverFrom" IS NULL)
        OR (
            "receiverAt" IS NOT NULL AND "receiverFrom" IS NOT NULL
            AND "receiverFrom" IN ('INSIDE', 'OUTSIDE', 'UNKNOWN')
        )
    );
