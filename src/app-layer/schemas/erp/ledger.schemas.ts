/**
 * Request schemas for an ERP book's general ledger (Inflect Business P15).
 * Strict: a `tenantId`, `bookId`, `version` or `createdByUserId` in a body is
 * a 400, never ignored.
 */
import { z } from 'zod';
import { ERP_MAX_OPENING_LINES } from '@/lib/erp/ledger';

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

// ─── Journals (P15.2a) ────────────────────────────────────────────────────

const amount = z.string().max(20);
const optionalCode = z.string().max(20).nullable().optional();
const recordId = z.string().max(64).nullable().optional();

export const ErpJournalLineBody = z
    .object({
        accountCode: z.string().max(30),
        side: z.enum(['DEBIT', 'CREDIT']),
        amount,
        currency: z.string().max(3).optional(),
        rate: z.string().max(20).optional(),
        costCenter: optionalCode,
        project: optionalCode,
        department: optionalCode,
        customerId: recordId,
        supplierId: recordId,
        documentRef: z.string().max(120).nullable().optional(),
        memo: z.string().max(600).nullable().optional(),
    })
    .strict();

export const ErpJournalDraftBody = z
    .object({
        commandId: z.string().min(8).max(200),
        entryDate: day,
        documentDate: day.optional(),
        memo: z.string().max(1000).nullable().optional(),
        correctsJournalId: recordId,
        lines: z.array(ErpJournalLineBody).min(2).max(200),
    })
    .strict();

/** A book's opening balances (P15.1b): the same opening again replays it. */
export const ErpOpeningImportBody = z
    .object({
        entryDate: day,
        documentDate: day.optional(),
        memo: z.string().max(1000).nullable().optional(),
        lines: z.array(ErpJournalLineBody).min(2).max(ERP_MAX_OPENING_LINES),
        controlTotals: z.record(z.string().min(1).max(20), z.string().max(20)).optional(),
    })
    .strict();

export const ErpJournalVersionBody = z.object({ expectedVersion: z.number().int().min(1) }).strict();

export const ErpJournalReversalBody = z
    .object({
        commandId: z.string().min(8).max(200),
        entryDate: day,
        memo: z.string().max(1000).nullable().optional(),
    })
    .strict();

export const ErpJournalListQuery = z
    .object({
        status: z.enum(['DRAFT', 'POSTED', 'DISCARDED']).optional(),
        kind: z.enum(['MANUAL', 'OPENING', 'SOURCE', 'REVERSAL']).optional(),
        periodCode: z.string().regex(/^\d{4}-\d{2}$/).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(64).optional(),
    })
    .strict();

/** A trial balance's window of periods (P15.3). */
export const ErpTrialBalanceQuery = z
    .object({
        from: z.string().regex(/^\d{4}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    })
    .strict();

/** One account's ledger over a window, a page at a time (P15.3). */
export const ErpAccountLedgerQuery = z
    .object({
        from: z.string().regex(/^\d{4}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}$/).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(64).optional(),
    })
    .strict();
