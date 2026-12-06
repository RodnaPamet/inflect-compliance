-- The workspace's financial year end (#6017, ISA 402).
--
-- The vendor report-coverage check measures the gap between a service
-- organisation's SOC 1 report period (extended by a bridge letter) and the
-- workspace's financial year end. Nothing stored that date, so it is two
-- nullable columns: the month and the day of the last day of the financial
-- year. NULL means "not set", and the check then says the gap cannot be
-- measured rather than assuming 31 December.
--
-- ADDITIVE ONLY. Nullable columns with no default are a catalogue change, no
-- backfill, and a still-running old container never names them, so a rolling
-- deploy is safe in both directions.
ALTER TABLE "Tenant"
  ADD COLUMN "financialYearEndMonth" INTEGER,
  ADD COLUMN "financialYearEndDay" INTEGER;

-- Both or neither, a real month, and a day that exists in every year: no
-- 29 February, so the year end is the same date every year. The writer's Zod
-- schema refuses the same values at the route; this is the backstop.
--
-- The second branch names both columns NOT NULL on purpose: a CHECK passes
-- when it evaluates to NULL, so without them a month with a NULL day would
-- make the range test NULL and be accepted.
ALTER TABLE "Tenant"
  ADD CONSTRAINT "Tenant_financial_year_end_valid"
  CHECK (
    ("financialYearEndMonth" IS NULL AND "financialYearEndDay" IS NULL)
    OR (
      "financialYearEndMonth" IS NOT NULL
      AND "financialYearEndDay" IS NOT NULL
      AND "financialYearEndMonth" BETWEEN 1 AND 12
      AND "financialYearEndDay" >= 1
      AND "financialYearEndDay" <= CASE
        WHEN "financialYearEndMonth" = 2 THEN 28
        WHEN "financialYearEndMonth" IN (4, 6, 9, 11) THEN 30
        ELSE 31
      END
    )
  );
