-- Margin per product and period (Infleqt Audit 8a, #6262).
--
-- A margin is a run of the same machinery as a valuation: the run names its sales file as
-- its main dataset, a purchase-costs file beside it is a source with the role PURCHASES,
-- and each of the products it lists is one result row with its periods. Nothing is
-- written by hand here: the columns are new and empty, and every CHECK is written again
-- with one procedure more.

SET lock_timeout = '10s';

ALTER TABLE "AuditInventoryResult"
    ADD COLUMN "cost" DECIMAL(50,6),
    ADD COLUMN "margin" DECIMAL(50,6),
    ADD COLUMN "lines" INTEGER,
    ADD COLUMN "revenueLines" INTEGER,
    ADD COLUMN "costedLines" INTEGER,
    ADD COLUMN "purchaseCostedLines" INTEGER,
    ADD COLUMN "periods" JSONB;

ALTER TABLE "AuditInventoryRun"
    DROP CONSTRAINT "AuditInventoryRun_procedure_known",
    ADD CONSTRAINT "AuditInventoryRun_procedure_known" CHECK ("procedure" IN ('VALUATION', 'AGEING', 'COUNT_COMPARISON', 'MARGIN')),
    -- Revenue and cost are in the sales' own currency.
    DROP CONSTRAINT "AuditInventoryRun_currency_shape",
    ADD CONSTRAINT "AuditInventoryRun_currency_shape" CHECK ("procedure" NOT IN ('VALUATION', 'MARGIN') OR "currency" IS NOT NULL);

ALTER TABLE "AuditInventoryResult"
    DROP CONSTRAINT "AuditInventoryResult_outcome_known",
    ADD CONSTRAINT "AuditInventoryResult_outcome_known" CHECK (
        CASE "procedure"
            WHEN 'VALUATION' THEN "outcome" IN ('ABOVE_SELLING_PRICE', 'ABOVE_LAST_PURCHASE', 'DOES_NOT_MULTIPLY', 'MARKED', 'NOT_TESTED', 'NOT_COMPARED_WITH_PURCHASE')
            WHEN 'AGEING' THEN "outcome" IN ('OBSOLETE', 'SLOW', 'MANY_YEARS_OF_STOCK', 'NOT_TESTED')
            WHEN 'COUNT_COMPARISON' THEN "outcome" IN ('SHORTAGE', 'SURPLUS', 'EQUAL', 'NOT_COMPARED')
            WHEN 'MARGIN' THEN "outcome" IN ('LISTED')
            ELSE false END),
    -- A margin row says how many of its lines had what, and gives a margin only when every one had both.
    ADD CONSTRAINT "AuditInventoryResult_margin_shape" CHECK (
        CASE WHEN "procedure" = 'MARGIN' THEN
            "lines" >= 1 AND "revenueLines" BETWEEN 0 AND "lines" AND "costedLines" BETWEEN 0 AND "lines"
            AND "purchaseCostedLines" BETWEEN 0 AND "costedLines"
            AND "value" IS NOT NULL AND "cost" IS NOT NULL AND "periods" IS NOT NULL
            AND ("margin" IS NOT NULL) = ("revenueLines" = "lines" AND "costedLines" = "lines")
        ELSE "lines" IS NULL AND "revenueLines" IS NULL AND "costedLines" IS NULL AND "purchaseCostedLines" IS NULL
            AND "cost" IS NULL AND "margin" IS NULL AND "periods" IS NULL END);

RESET lock_timeout;
