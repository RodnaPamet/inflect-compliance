-- Inflect Business P21 (review): what is still to pay of an amount may be
-- taken back once no payment holds any of it, and says who took it back; what
-- was paid stays paid. Whoever proposed a payment limit may take the proposal
-- back while nobody has decided it.

-- AlterTable
ALTER TABLE "ErpPaymentLimit" ADD COLUMN "withdrawnAt" TIMESTAMP(3),
ADD COLUMN "withdrawnByUserId" TEXT;

-- AlterTable
ALTER TABLE "ErpPaymentObligation" ADD COLUMN "withdrawnAt" TIMESTAMP(3),
ADD COLUMN "withdrawnByUserId" TEXT;

ALTER TABLE "ErpPaymentLimit" DROP CONSTRAINT "ErpPaymentLimit_shape";
ALTER TABLE "ErpPaymentLimit" ADD CONSTRAINT "ErpPaymentLimit_shape"
    CHECK ("limitRevision" >= 1 AND "instructionMaxMinor" >= 1 AND "batchMaxMinor" >= "instructionMaxMinor" AND "dayMaxMinor" >= "batchMaxMinor"
       AND "dayMaxMinor" <= 2000000000
       AND ("secondApproverFromMinor" IS NULL OR "secondApproverFromMinor" >= 1)
       AND "approvalDays" BETWEEN 1 AND 30
       AND "limitStatus" IN ('PROPOSED', 'IN_FORCE', 'SUPERSEDED', 'REJECTED', 'WITHDRAWN')
       AND (("limitStatus" IN ('PROPOSED', 'WITHDRAWN')) = ("decidedAt" IS NULL))
       AND (("decidedAt" IS NULL) = ("decidedByUserId" IS NULL))
       AND ("decidedByUserId" IS NULL OR "decidedByUserId" <> "proposedByUserId")
       AND (("limitStatus" = 'WITHDRAWN') = ("withdrawnAt" IS NOT NULL))
       AND (("withdrawnAt" IS NULL) = ("withdrawnByUserId" IS NULL))
       AND ("withdrawnByUserId" IS NULL OR "withdrawnByUserId" = "proposedByUserId")
       AND "version" >= 1);

-- An amount taken back before these columns existed names nobody.
ALTER TABLE "ErpPaymentObligation" ADD CONSTRAINT "ErpPaymentObligation_withdrawal"
    CHECK ((("withdrawnAt" IS NULL) = ("withdrawnByUserId" IS NULL)) AND ("withdrawnAt" IS NULL OR "obligationStatus" = 'WITHDRAWN'));

CREATE OR REPLACE FUNCTION erp_payment_limit_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."limitStatus" <> 'PROPOSED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_PAYMENT_LIMIT_FIXED: a limit begins as a proposal';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - ARRAY['limitStatus', 'decidedByUserId', 'decidedAt', 'withdrawnByUserId', 'withdrawnAt', 'version'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['limitStatus', 'decidedByUserId', 'decidedAt', 'withdrawnByUserId', 'withdrawnAt', 'version'])
       OR NEW."version" <> OLD."version" + 1
       OR (OLD."decidedAt" IS NOT NULL AND (NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt" OR NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId"))
       OR NOT ((OLD."limitStatus" = 'PROPOSED' AND NEW."limitStatus" IN ('IN_FORCE', 'REJECTED', 'WITHDRAWN'))
            OR (OLD."limitStatus" = 'IN_FORCE' AND NEW."limitStatus" = 'SUPERSEDED')) THEN
        RAISE EXCEPTION 'ERP_PAYMENT_LIMIT_FIXED: a changed limit is a new revision';
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION erp_payment_obligation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."obligationStatus" <> 'PROPOSED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_PAYMENT_OBLIGATION_FIXED: an amount to pay begins as a proposal';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_treasury_rewrap(to_jsonb(OLD), to_jsonb(NEW), ARRAY['obligationLabel']) THEN RETURN NEW; END IF;
    IF (to_jsonb(NEW) - ARRAY['obligationStatus', 'decidedByUserId', 'decidedAt', 'withdrawnByUserId', 'withdrawnAt', 'version'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['obligationStatus', 'decidedByUserId', 'decidedAt', 'withdrawnByUserId', 'withdrawnAt', 'version'])
       OR NEW."version" <> OLD."version" + 1
       OR (OLD."decidedAt" IS NOT NULL AND (NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt" OR NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId"))
       OR (NEW."obligationStatus" = 'WITHDRAWN' AND (NEW."withdrawnByUserId" IS NULL OR NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt"))
       OR NOT ((OLD."obligationStatus" = 'PROPOSED' AND NEW."obligationStatus" IN ('APPROVED', 'REJECTED', 'WITHDRAWN'))
            OR (OLD."obligationStatus" = 'APPROVED' AND NEW."obligationStatus" = 'WITHDRAWN')) THEN
        RAISE EXCEPTION 'ERP_PAYMENT_OBLIGATION_FIXED: a changed amount is a new revision of its source';
    END IF;
    IF NEW."obligationStatus" = 'WITHDRAWN' THEN
        PERFORM pg_advisory_xact_lock(hashtext('erp-book:' || NEW."bookId"));
        -- What was settled stays paid; only a payment still on its way holds it.
        IF EXISTS (SELECT 1 FROM "ErpPaymentInstruction" i WHERE i."obligationId" = NEW."id"
                    AND i."lineState" IN ('PREPARED', 'DISPATCHED', 'UNKNOWN', 'ACCEPTED')) THEN
            RAISE EXCEPTION 'ERP_PAYMENT_OBLIGATION_IN_BATCH: a payment of it is on its way';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
