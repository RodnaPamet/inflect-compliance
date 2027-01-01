-- Two new words of payroll for 2027 (Inflect Business P29). They are in a
-- migration of their own, because Postgres uses a new enum value only once the
-- transaction that added it has committed.

-- Electronic food vouchers, recorded for one person.
ALTER TYPE "ErpPayComponentKind" ADD VALUE IF NOT EXISTS 'FOOD_VOUCHER';
-- The final tax withheld on the part of them above the untaxed amount.
ALTER TYPE "ErpPayrollLiability" ADD VALUE IF NOT EXISTS 'VOUCHER_TAX';
