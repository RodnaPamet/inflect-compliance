import { z } from 'zod';

import { isValidFinancialYearEnd } from '@/lib/financial-year-end';

/**
 * `PUT /api/t/:slug/admin/financial-year-end` — a month and a day that exist in
 * every year, or both null to clear it. The CHECK
 * `Tenant_financial_year_end_valid` holds the same rule for every other writer.
 */
export const UpdateFinancialYearEndInput = z
    .object({
        month: z.number().int().min(1).max(12).nullable(),
        day: z.number().int().min(1).max(31).nullable(),
    })
    .strict()
    .refine((v) => (v.month === null) === (v.day === null), {
        message: 'Give both the month and the day, or neither.',
    })
    .refine((v) => v.month === null || v.day === null || isValidFinancialYearEnd(v.month, v.day), {
        message: 'That day does not exist in that month every year.',
    });

export type UpdateFinancialYearEndInput = z.infer<typeof UpdateFinancialYearEndInput>;
