-- P16.H: a queued due reminder is withdrawn, never sent, when its item was
-- settled, disputed or changed between queueing and delivery. The delivery
-- run re-reads the item under the book lock; a withdrawn reminder keeps its
-- reason and never changes again.

ALTER TABLE "ErpDueReminder" ADD COLUMN "withdrawnReason" TEXT;
ALTER TABLE "ErpDueReminder" ADD COLUMN "withdrawnAt" TIMESTAMP(3);

ALTER TABLE "ErpDueReminder" DROP CONSTRAINT "ErpDueReminder_shape";
ALTER TABLE "ErpDueReminder" ADD CONSTRAINT "ErpDueReminder_shape"
    CHECK ("reminderStage" IN ('DUE_SOON', 'OVERDUE', 'OVERDUE_30')
       AND "channel" = 'TEST_SINK'
       AND "outstandingMinor" BETWEEN 1 AND 2000000000
       AND "currency" ~ '^[A-Z]{3}$'
       AND (("deliveryStatus" = 'QUEUED' AND "deliveryRef" IS NULL AND "deliveredAt" IS NULL
             AND "withdrawnReason" IS NULL AND "withdrawnAt" IS NULL)
         OR ("deliveryStatus" = 'SENT' AND "deliveredAt" IS NOT NULL AND char_length("deliveryRef") BETWEEN 1 AND 120
             AND "withdrawnReason" IS NULL AND "withdrawnAt" IS NULL)
         OR ("deliveryStatus" = 'WITHDRAWN' AND "deliveryRef" IS NULL AND "deliveredAt" IS NULL AND "withdrawnAt" IS NOT NULL
             AND "withdrawnReason" IN ('SETTLED', 'DISPUTED', 'AMOUNT_CHANGED'))));

CREATE OR REPLACE FUNCTION erp_due_reminder_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    i RECORD;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."deliveryStatus" <> 'QUEUED' THEN
            RAISE EXCEPTION 'ERP_REMINDER_FIXED: a reminder begins queued';
        END IF;
        SELECT * INTO i FROM "ErpOpenItem" WHERE "id" = NEW."openItemId";
        IF i."id" IS NULL OR i."tenantId" <> NEW."tenantId" OR i."bookId" <> NEW."bookId"
           OR i."counterpartyKind" <> 'CUSTOMER' OR i."customerId" <> NEW."customerId" OR i."signedMinor" <= 0
           OR i."currency" <> NEW."currency" OR NEW."outstandingMinor" > i."signedMinor" THEN
            RAISE EXCEPTION 'ERP_REMINDER_INVALID: a reminder is about a customer''s receivable of the book';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."deliveryStatus" <> 'QUEUED' THEN
        RAISE EXCEPTION 'ERP_REMINDER_FIXED: a sent or withdrawn reminder never changes';
    END IF;
    IF (to_jsonb(NEW) - 'deliveryStatus' - 'deliveryRef' - 'deliveredAt' - 'withdrawnReason' - 'withdrawnAt')
       IS DISTINCT FROM (to_jsonb(OLD) - 'deliveryStatus' - 'deliveryRef' - 'deliveredAt' - 'withdrawnReason' - 'withdrawnAt')
       OR NEW."deliveryStatus" NOT IN ('SENT', 'WITHDRAWN') THEN
        RAISE EXCEPTION 'ERP_REMINDER_FIXED: a reminder is only marked sent or withdrawn, once';
    END IF;
    RETURN NEW;
END;
$$;
