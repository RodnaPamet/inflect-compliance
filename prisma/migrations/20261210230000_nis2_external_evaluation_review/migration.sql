-- External NIS2 assessment, step 3: the assessor's review (#6289, epic #6286).
--
-- Each drafted verdict gains the assessor's decision: ACCEPTED (the AI draft
-- stands) or OVERRIDDEN (another verdict, with a note). Additive: five
-- nullable columns and CHECKs on an existing table, no data moved.

ALTER TABLE "Nis2ExternalEvaluationItem"
    ADD COLUMN "reviewDecision" TEXT,
    ADD COLUMN "finalVerdict"   TEXT,
    ADD COLUMN "reviewNote"     TEXT,
    ADD COLUMN "reviewedById"   TEXT,
    ADD COLUMN "reviewedAt"     TIMESTAMP(3);

-- The decision is one of two, and the confirmed verdict one of the model's four:
-- NOT_ASSESSED is never a final verdict.
ALTER TABLE "Nis2ExternalEvaluationItem"
    ADD CONSTRAINT "Nis2ExternalEvaluationItem_review_decision"
    CHECK ("reviewDecision" IS NULL OR "reviewDecision" IN ('ACCEPTED', 'OVERRIDDEN'));
ALTER TABLE "Nis2ExternalEvaluationItem"
    ADD CONSTRAINT "Nis2ExternalEvaluationItem_final_verdict"
    CHECK ("finalVerdict" IS NULL OR "finalVerdict" IN ('MET', 'PARTIAL', 'NOT_MET', 'NO_EVIDENCE'));

-- A review is whole or absent: decision, verdict, reviewer and time together.
ALTER TABLE "Nis2ExternalEvaluationItem"
    ADD CONSTRAINT "Nis2ExternalEvaluationItem_review_whole"
    CHECK (
        ("reviewDecision" IS NULL) = ("finalVerdict" IS NULL)
        AND ("reviewDecision" IS NULL) = ("reviewedAt" IS NULL)
        AND ("reviewDecision" IS NULL) = ("reviewedById" IS NULL)
    );

-- Accepting keeps the draft; overriding changes it, and says why.
ALTER TABLE "Nis2ExternalEvaluationItem"
    ADD CONSTRAINT "Nis2ExternalEvaluationItem_review_against_draft"
    CHECK (
        "reviewDecision" IS NULL
        OR ("reviewDecision" = 'ACCEPTED' AND "finalVerdict" = "verdict")
        OR ("reviewDecision" = 'OVERRIDDEN' AND "finalVerdict" <> "verdict" AND "reviewNote" IS NOT NULL)
    );
