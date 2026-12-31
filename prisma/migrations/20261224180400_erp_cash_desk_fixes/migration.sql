-- Inflect Business P21 (review): nobody alone moves the cash in a drawer.
-- A drawer is handed on by somebody who neither keeps it nor takes it over,
-- and whoever kept it on or after a count's day neither counts nor reviews
-- it. A journal reaches a drawer's account only through a cash voucher, a
-- count, a bank match, an opening or a reviewed reversal. Money a bank sent
-- back may belong to a payment that named no customer or supplier.

-- AlterTable
ALTER TABLE "ErpCashBox" ADD COLUMN "custodianChangedByUserId" TEXT,
ADD COLUMN "custodianSince" TIMESTAMP(3),
ADD COLUMN "previousCustodianUserId" TEXT;

-- AlterTable
ALTER TABLE "ErpCashCount" ADD COLUMN "keeperUserId" TEXT;

CREATE OR REPLACE FUNCTION erp_cash_box_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT erp_treasury_same(to_jsonb(OLD), to_jsonb(NEW), ARRAY['id', 'tenantId', 'bookId', 'currency', 'ledgerAccountId', 'createdByUserId', 'createdAt'])
       OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_CASH_BOX_FIXED: a box keeps its account and currency';
    END IF;
    IF NEW."custodianUserId" = OLD."custodianUserId" THEN
        IF NOT erp_treasury_same(to_jsonb(OLD), to_jsonb(NEW), ARRAY['previousCustodianUserId', 'custodianSince', 'custodianChangedByUserId']) THEN
            RAISE EXCEPTION 'ERP_CASH_BOX_FIXED: who kept a box changes only as it is handed on';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."previousCustodianUserId" IS DISTINCT FROM OLD."custodianUserId" OR NEW."custodianSince" IS NULL OR NEW."custodianChangedByUserId" IS NULL
       OR (OLD."custodianSince" IS NOT NULL AND NEW."custodianSince" < OLD."custodianSince") THEN
        RAISE EXCEPTION 'ERP_CASH_BOX_FIXED: a box handed on says who kept it, since when and who handed it on';
    END IF;
    IF NEW."custodianChangedByUserId" IN (OLD."custodianUserId", NEW."custodianUserId") THEN
        RAISE EXCEPTION 'ERP_CASH_COUNT_NOT_INDEPENDENT: neither keeper of a drawer hands it on';
    END IF;
    RETURN NEW;
END;
$$;

-- Kept on a day or since: the keeper now, or the keeper before when the
-- handover was on that day or later, by the calendar of the book.
CREATE OR REPLACE FUNCTION erp_cash_box_kept(box_id text, person text, on_day date) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM "ErpCashBox" b JOIN "ErpBook" k ON k."id" = b."bookId" AND k."tenantId" = b."tenantId"
         WHERE b."id" = box_id
           AND (b."custodianUserId" = person
                OR (b."previousCustodianUserId" = person
                    AND (b."custodianSince" AT TIME ZONE 'UTC' AT TIME ZONE k."timeZone")::date >= on_day)))
$$;

CREATE OR REPLACE FUNCTION erp_cash_voucher_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."voucherStatus" <> 'PROPOSED' OR NEW."version" <> 1 OR NOT EXISTS (
            SELECT 1 FROM "ErpCashBox" b WHERE b."id" = NEW."cashBoxId" AND b."tenantId" = NEW."tenantId" AND b."bookId" = NEW."bookId"
               AND b."currency" = NEW."currency" AND b."boxStatus" = 'ACTIVE') THEN
            RAISE EXCEPTION 'ERP_CASH_VOUCHER_FIXED: a voucher begins as a proposal on an open box';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_treasury_rewrap(to_jsonb(OLD), to_jsonb(NEW), ARRAY['voucherMemo']) THEN RETURN NEW; END IF;
    IF (to_jsonb(NEW) - ARRAY['voucherStatus', 'voucherRejectCode', 'journalId', 'decidedByUserId', 'decidedAt', 'version'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['voucherStatus', 'voucherRejectCode', 'journalId', 'decidedByUserId', 'decidedAt', 'version'])
       OR NEW."version" <> OLD."version" + 1 OR OLD."voucherStatus" <> 'PROPOSED' THEN
        RAISE EXCEPTION 'ERP_CASH_VOUCHER_FIXED: a decided voucher never changes; record the opposite voucher';
    END IF;
    IF NEW."voucherStatus" = 'APPROVED' AND NOT EXISTS (
        SELECT 1 FROM "ErpJournal" j JOIN "ErpSourceEvent" s ON s."journalId" = j."id"
         WHERE j."id" = NEW."journalId" AND j."bookId" = NEW."bookId" AND j."status" = 'POSTED' AND s."sourceSystem" = 'ERP_CASH' AND s."sourceId" = NEW."id") THEN
        RAISE EXCEPTION 'ERP_CASH_VOUCHER_JOURNAL: an approved voucher has its own posted journal';
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION erp_cash_count_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    keeper text;
BEGIN
    SELECT b."custodianUserId" INTO keeper FROM "ErpCashBox" b WHERE b."id" = NEW."cashBoxId" AND b."tenantId" = NEW."tenantId" AND b."bookId" = NEW."bookId" AND b."currency" = NEW."currency";
    IF TG_OP = 'INSERT' THEN
        IF keeper IS NULL OR NOT EXISTS (SELECT 1 FROM "ErpCashBox" b WHERE b."id" = NEW."cashBoxId" AND b."boxStatus" = 'ACTIVE') OR NEW."countStatus" <> 'COUNTED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_CASH_COUNT_FIXED: a count is of the book''s own box and begins unreviewed';
        END IF;
        IF NEW."keeperUserId" IS DISTINCT FROM keeper THEN
            RAISE EXCEPTION 'ERP_CASH_COUNT_FIXED: a count names who kept the drawer';
        END IF;
        IF erp_cash_box_kept(NEW."cashBoxId", NEW."countedByUserId", NEW."countDay") THEN
            RAISE EXCEPTION 'ERP_CASH_COUNT_NOT_INDEPENDENT: whoever keeps the drawer does not count it';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_treasury_rewrap(to_jsonb(OLD), to_jsonb(NEW), ARRAY['countNote']) THEN RETURN NEW; END IF;
    IF (to_jsonb(NEW) - ARRAY['countStatus', 'varianceCode', 'varianceAccountId', 'journalId', 'reviewedByUserId', 'reviewedAt', 'version'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['countStatus', 'varianceCode', 'varianceAccountId', 'journalId', 'reviewedByUserId', 'reviewedAt', 'version'])
       OR NEW."version" <> OLD."version" + 1 OR OLD."countStatus" <> 'COUNTED' THEN
        RAISE EXCEPTION 'ERP_CASH_COUNT_FIXED: a count never changes; count again';
    END IF;
    IF NEW."reviewedByUserId" = NEW."keeperUserId" OR erp_cash_box_kept(NEW."cashBoxId", NEW."reviewedByUserId", NEW."countDay") THEN
        RAISE EXCEPTION 'ERP_CASH_COUNT_NOT_INDEPENDENT: whoever keeps the drawer does not review its count';
    END IF;
    IF NEW."journalId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "ErpJournal" j JOIN "ErpSourceEvent" s ON s."journalId" = j."id"
         WHERE j."id" = NEW."journalId" AND j."bookId" = NEW."bookId" AND j."status" = 'POSTED' AND s."sourceSystem" = 'ERP_CASH' AND s."sourceId" = NEW."id") THEN
        RAISE EXCEPTION 'ERP_CASH_COUNT_JOURNAL: a variance has its own posted journal';
    END IF;
    RETURN NEW;
END;
$$;

-- A box is opened under the book's lock and a journal is posted under it, so
-- a draft written before the box existed is caught here.
CREATE OR REPLACE FUNCTION erp_journal_cash_box_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."status" <> 'DRAFT' OR NEW."status" <> 'POSTED' OR NEW."kind" IN ('OPENING', 'REVERSAL') THEN RETURN NEW; END IF;
    IF EXISTS (
        SELECT 1 FROM "ErpJournalLine" l
          JOIN "ErpCashBox" b ON b."tenantId" = l."tenantId" AND b."ledgerAccountId" = l."accountId" AND b."boxStatus" = 'ACTIVE'
         WHERE l."journalId" = NEW."id")
       AND NOT EXISTS (SELECT 1 FROM "ErpSourceEvent" s WHERE s."journalId" = NEW."id" AND s."sourceSystem" IN ('ERP_CASH', 'ERP_BANK')) THEN
        RAISE EXCEPTION 'ERP_CASH_BOX_ACCOUNT: a drawer''s account moves by its vouchers and counts';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_journal_cash_box_guard BEFORE UPDATE ON "ErpJournal" FOR EACH ROW EXECUTE FUNCTION erp_journal_cash_box_guard();

-- A returned salary or tax payment names no customer or supplier.
ALTER TABLE "ErpBankMatchTarget" DROP CONSTRAINT "ErpBankMatchTarget_shape";
ALTER TABLE "ErpBankMatchTarget" ADD CONSTRAINT "ErpBankMatchTarget_shape"
    CHECK ("position" BETWEEN 1 AND 100
       AND "targetKind" IN ('OPEN_ITEM', 'ON_ACCOUNT', 'FEE', 'DISCOUNT', 'FX_DIFFERENCE', 'TRANSFER', 'OTHER', 'RETURN')
       AND "signedMinor" <> 0 AND "signedMinor" BETWEEN -2000000000 AND 2000000000
       AND (("targetKind" IN ('OPEN_ITEM')) = ("openItemId" IS NOT NULL))
       AND (("targetKind" = 'RETURN') = ("returnsMatchId" IS NOT NULL))
       AND ("customerId" IS NULL OR "supplierId" IS NULL)
       AND ("targetKind" = 'RETURN'
            OR (("targetKind" IN ('OPEN_ITEM', 'ON_ACCOUNT')) = ("customerId" IS NOT NULL OR "supplierId" IS NOT NULL)))
       AND ("documentRef" IS NULL OR char_length("documentRef") BETWEEN 1 AND 60));
