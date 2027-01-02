/**
 * Request schemas for a year's corporate tax (Inflect Business P19). Strict:
 * a `tenantId`, a computed row or a tax figure in a body is a 400, never
 * ignored. Amounts are decimal text in the currency of the tax year, and a
 * proof is only ever a reference and a SHA-256.
 */
import { z } from 'zod';
import { CIT_ACTIVITIES, CIT_ADVANCE_REGIMES, CIT_ENTRY_KINDS, CIT_LOSS_ELECTIONS, CIT_OVERPAID_USES } from '@/lib/erp/cit/contract';
import { CIT_ACCOUNTANT_TIES, CIT_ENTITY_KINDS, CIT_REPRESENTATIVES_MAX } from '@/lib/erp/cit/profile';

const id = z.string().min(1).max(64);
const year = z.number().int().min(2000).max(2100);
const amount = z.string().regex(/^(0|[1-9]\d{0,12})(\.\d{1,2})?$/);
const signedAmount = z.string().regex(/^-?(0|[1-9]\d{0,12})(\.\d{1,2})?$/);

export const ErpCitYearQuery = z.object({ bookId: id, taxYear: z.coerce.number().int().min(2000).max(2100) }).strict();

export const ErpCitFactsBody = z
    .object({
        bookId: id,
        taxYear: year,
        activity: z.enum(CIT_ACTIVITIES),
        lossElection: z.enum(CIT_LOSS_ELECTIONS).nullable().optional(),
        advanceRegime: z.enum(CIT_ADVANCE_REGIMES).nullable().optional(),
        advancesDetermined: amount.nullable().optional(),
        overpaidUse: z.enum(CIT_OVERPAID_USES).nullable().optional(),
        donations: z.object({ limit10: amount, limit50: amount, limit15: amount, outside: amount }).strict().nullable().optional(),
        interest: z
            .object({
                scopedExpense: amount, allExpense: amount, allIncome: amount, debtOpening: amount, debtClosing: amount, equityOpening: signedAmount,
                equityClosing: signedAmount, borrowingCosts: amount, borrowingIncome: amount,
            })
            .strict().nullable().optional(),
        nextYear: z
            .object({ netSales: amount, forecastProfit: amount, formedInYear: z.number().int().min(1900).max(2100).nullable().optional(), choosesQuarterly: z.boolean().optional() })
            .strict().nullable().optional(),
        /** 0 when the year had no facts when it was read. */
        expectedVersion: z.number().int().min(0),
    })
    .strict();

export const ErpCitEntryBody = z
    .object({
        bookId: id,
        taxYear: year,
        entryKind: z.enum(CIT_ENTRY_KINDS),
        entryCode: z.string().regex(/^(\d{2,5}|[A-Z_]{5,20})$/),
        amount,
        used: amount.nullable().optional(),
        occurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        proofRef: z.string().min(1).max(120),
        proofSha256: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
        explanation: z.string().max(1000).nullable().optional(),
        addition: z.boolean().optional(),
        commandId: z.string().min(8).max(200),
    })
    .strict();

export const ErpCitEntryRemoveBody = z.object({ expectedVersion: z.number().int().min(1) }).strict();

const text = z.string().max(500);
const maybe = text.nullable().optional();
const person = z.object({ name: text, personalNumber: text }).strict();

export const ErpCitBookQuery = z.object({ bookId: id }).strict();
/** What a field may hold is decided by the rules the form uses too (`src/lib/erp/cit/profile.ts`). */
export const ErpCitProfileBody = z
    .object({
        bookId: id,
        /** 0 when the company had no details when they were read. */
        expectedRevision: z.number().int().min(0),
        profile: z
            .object({
                companyName: text, entityKind: z.enum(CIT_ENTITY_KINDS),
                address: z.object({ region: maybe, municipality: maybe, city: text, street: text, postalCode: maybe }).strict(),
                representatives: z.array(person).max(CIT_REPRESENTATIVES_MAX),
                accountant: z.discriminatedUnion('kind', [
                    person.extend({ kind: z.literal('PERSON'), tie: z.enum(CIT_ACCOUNTANT_TIES) }).strict(),
                    z.object({ kind: z.literal('FIRM'), name: text, companyNumber: text }).strict(),
                ]),
                activityCode: text, activityName: text, hasPlaceAbroad: z.boolean(), hasIncomeAbroad: z.boolean(),
                refund: z.object({ bankName: text, iban: text, bic: text }).strict().nullable(),
            })
            .strict(),
    })
    .strict();
