-- Infleqt Audit 7d: what a decision about an aged item may say.
--
-- The results of an ageing were already allowed for by 7c. A decision about one names
-- the item's value (owner decision, 2026-12-30), and two of its codes are new: sold since
-- the list's day at or above its cost, and kept on purpose. The CHECK is written again
-- with both; it rewrites no row, and the build before it writes neither.

SET lock_timeout = '5s';

ALTER TABLE "AuditInventoryDecision"
    DROP CONSTRAINT "AuditInventoryDecision_code_known",
    ADD CONSTRAINT "AuditInventoryDecision_code_known" CHECK (
        CASE "source"
            WHEN 'COUNT_LINE' THEN "decisionCode" IN ('ERROR', 'GOODS_IN_TRANSIT', 'MOVED_DURING_COUNT', 'UNIT_DIFFERENCE', 'CORRECTED_AFTER_COUNT', 'OTHER')
            -- Of every procedure; which of them each one offers is the usecase's to say.
            WHEN 'RESULT' THEN "decisionCode" IN ('ERROR', 'PRICE_NOT_TYPICAL', 'OTHER_COSTS', 'WRITTEN_DOWN_ELSEWHERE', 'UNIT_DIFFERENCE', 'GOODS_IN_TRANSIT', 'MOVED_DURING_COUNT', 'CORRECTED_AFTER_COUNT', 'SOLD_SINCE', 'KEPT_ON_PURPOSE', 'OTHER')
            ELSE false END);

RESET lock_timeout;
