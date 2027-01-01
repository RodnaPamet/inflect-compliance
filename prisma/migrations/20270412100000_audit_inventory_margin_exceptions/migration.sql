-- The exceptions of a margin (Infleqt Audit 8b, #6263).
--
-- A margin finds products with a loss, products with lines sold below their own cost, thin
-- margins and sharp moves of a margin rate between two periods. Each is a result row of its
-- outcome with the shortfall a decision speaks of. The columns are new and empty, and the
-- CHECKs are written again with the outcomes and the shape of each.

SET lock_timeout = '10s';

ALTER TABLE "AuditInventoryResult"
    ADD COLUMN "shortfall" DECIMAL(50,6),
    ADD COLUMN "belowCostLines" INTEGER,
    ADD COLUMN "movedFromOn" DATE,
    ADD COLUMN "movedToOn" DATE;

ALTER TABLE "AuditInventoryResult"
    DROP CONSTRAINT "AuditInventoryResult_outcome_known",
    ADD CONSTRAINT "AuditInventoryResult_outcome_known" CHECK (
        CASE "procedure"
            WHEN 'VALUATION' THEN "outcome" IN ('ABOVE_SELLING_PRICE', 'ABOVE_LAST_PURCHASE', 'DOES_NOT_MULTIPLY', 'MARKED', 'NOT_TESTED', 'NOT_COMPARED_WITH_PURCHASE')
            WHEN 'AGEING' THEN "outcome" IN ('OBSOLETE', 'SLOW', 'MANY_YEARS_OF_STOCK', 'NOT_TESTED')
            WHEN 'COUNT_COMPARISON' THEN "outcome" IN ('SHORTAGE', 'SURPLUS', 'EQUAL', 'NOT_COMPARED')
            WHEN 'MARGIN' THEN "outcome" IN ('LISTED', 'NEGATIVE', 'BELOW_COST', 'THIN', 'SHARP_MOVE')
            ELSE false END),
    ADD CONSTRAINT "AuditInventoryResult_margin_exception_shape" CHECK (
        CASE WHEN "procedure" = 'MARGIN' THEN
            -- A listed product has no shortfall; every exception has one, above nothing but a move's, which has a sign.
            ("shortfall" IS NULL) = ("outcome" = 'LISTED')
            AND ("outcome" NOT IN ('NEGATIVE', 'BELOW_COST', 'THIN') OR "shortfall" > 0)
            -- A loss and a thin margin are of a whole margin.
            AND ("outcome" NOT IN ('NEGATIVE', 'THIN') OR "margin" IS NOT NULL)
            AND ("belowCostLines" IS NOT NULL) = ("outcome" = 'BELOW_COST')
            AND ("belowCostLines" IS NULL OR "belowCostLines" BETWEEN 1 AND "lines")
            AND ("movedFromOn" IS NOT NULL) = ("outcome" = 'SHARP_MOVE')
            AND ("movedToOn" IS NOT NULL) = ("outcome" = 'SHARP_MOVE')
            AND ("movedFromOn" IS NULL OR "movedFromOn" < "movedToOn")
        ELSE "shortfall" IS NULL AND "belowCostLines" IS NULL AND "movedFromOn" IS NULL AND "movedToOn" IS NULL END);

-- What a margin exception is decided as, beside every other procedure's.
ALTER TABLE "AuditInventoryDecision"
    DROP CONSTRAINT "AuditInventoryDecision_code_known",
    ADD CONSTRAINT "AuditInventoryDecision_code_known" CHECK (
        CASE "source"
            WHEN 'COUNT_LINE' THEN "decisionCode" IN ('ERROR', 'GOODS_IN_TRANSIT', 'MOVED_DURING_COUNT', 'UNIT_DIFFERENCE', 'CORRECTED_AFTER_COUNT', 'OTHER')
            -- Of every procedure; which of them each one offers is the usecase's to say.
            WHEN 'RESULT' THEN "decisionCode" IN ('ERROR', 'PRICE_NOT_TYPICAL', 'OTHER_COSTS', 'WRITTEN_DOWN_ELSEWHERE', 'UNIT_DIFFERENCE', 'GOODS_IN_TRANSIT', 'MOVED_DURING_COUNT', 'CORRECTED_AFTER_COUNT', 'SOLD_SINCE', 'KEPT_ON_PURPOSE',
                                                  'PROMOTION_OR_DISCOUNT', 'CLEARANCE', 'COST_TIMING', 'COST_ALLOCATION', 'OTHER')
            ELSE false END);

RESET lock_timeout;
