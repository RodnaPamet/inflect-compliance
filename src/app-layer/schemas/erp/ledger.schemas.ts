/**
 * Request schemas for an ERP book's general ledger (Inflect Business P15).
 * Strict: a `tenantId`, `bookId`, `version` or `createdByUserId` in a body is
 * a 400, never ignored.
 */
import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const dimension = z.enum(['COST_CENTER', 'PROJECT', 'DEPARTMENT']);

export const ErpAccountCreateBody = z
    .object({
        code: z.string().max(30),
        label: z.string().max(300),
        nature: z.enum(['DEBIT', 'CREDIT']),
        kind: z.enum(['POSTING', 'PARENT']),
        parentCode: z.string().max(30).nullable().optional(),
        currency: z.string().max(3).nullable().optional(),
        controlKind: z.enum(['NONE', 'RECEIVABLE', 'PAYABLE', 'VAT', 'PAYROLL', 'INVENTORY', 'BANK']).optional(),
        restricted: z.boolean().optional(),
        requiredDimensions: z.array(dimension).max(3).optional(),
        statementLine: z.string().max(60).nullable().optional(),
        effectiveFrom: day,
        effectiveTo: day.nullable().optional(),
    })
    .strict();

export const ErpAccountChangeBody = z
    .object({
        expectedVersion: z.number().int().min(1),
        label: z.string().max(300).optional(),
        statementLine: z.string().max(60).nullable().optional(),
        restricted: z.boolean().optional(),
        requiredDimensions: z.array(dimension).max(3).optional(),
        effectiveTo: day.nullable().optional(),
    })
    .strict();

export const ErpAccountListQuery = z
    .object({
        kind: z.enum(['POSTING', 'PARENT']).optional(),
        controlKind: z.enum(['NONE', 'RECEIVABLE', 'PAYABLE', 'VAT', 'PAYROLL', 'INVENTORY', 'BANK']).optional(),
    })
    .strict();

export const ErpDimensionValueCreateBody = z
    .object({ dimension, code: z.string().max(30), label: z.string().max(200) })
    .strict();

export const ErpDimensionValueChangeBody = z
    .object({ expectedVersion: z.number().int().min(1), label: z.string().max(200).optional(), active: z.boolean().optional() })
    .strict();

export const ErpDimensionValueListQuery = z.object({ dimension: dimension.optional() }).strict();
