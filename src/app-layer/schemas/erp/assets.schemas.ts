/**
 * Request schemas for ERP's fixed assets and depreciation (Inflect Business
 * P18.1). Strict: a `tenantId`, a status, a computed figure or an approver in
 * a body is a 400, never ignored. Amounts are decimal text, in euro.
 */
import { z } from 'zod';
import { ASSET_CLOSED_CODES } from '@/app-layer/usecases/erp/assets/support';
import { ASSET_STATUSES } from '@/app-layer/usecases/erp/assets/reads';
import { DEPRECIATION_RUN_STATUSES } from '@/app-layer/usecases/erp/assets/depreciation';
import { parseSignedMinor } from '@/lib/erp/ledger';
import { ASSET_TAX_REGIMES, TAX_ASSET_CATEGORIES } from '@/lib/erp/assets/tax-ruleset';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const periodCode = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const id = z.string().min(1).max(64);
const commandId = z.string().min(8).max(200);
const version = z.number().int().min(1);
const code = z.string().min(1).max(40);
const label = z.string().min(1).max(160);
const ref = z.string().min(1).max(120);
const months = z.number().int().min(1).max(1200);
const taxCategory = z.enum(TAX_ASSET_CATEGORIES);
const closedCode = z.enum(ASSET_CLOSED_CODES);
const limit = z.coerce.number().int().min(1).max(200).optional();
const cursor = z.string().max(64).optional();

/** Decimal text as whole cents; zero is an amount here, a minus is not. */
const amountMinor = z.string().min(1).max(24).transform((text, issue) => {
    const minor = parseSignedMinor(text);
    if (minor === null || minor < 0) {
        issue.addIssue({ code: 'custom', message: 'An amount is written like 1234.56.' });
        return z.NEVER;
    }
    return minor;
});

const share = z.object({ costCenter: code.nullish(), department: code.nullish(), shareBp: z.number().int().min(1).max(10000) }).strict();
const accounts = { costAccount: code, accumulatedAccount: code, expenseAccount: code, impairmentAccount: code, gainAccount: code, lossAccount: code };

export const ErpAssetClassBody = z.object({ code, label, ...accounts, usefulLifeMonths: months, taxCategory }).strict();

export const ErpAssetClassChangeBody = z
    .object({
        expectedVersion: version, label: label.optional(), usefulLifeMonths: months.optional(), taxCategory: taxCategory.optional(), retire: z.literal(true).optional(),
        costAccount: code.optional(), accumulatedAccount: code.optional(), expenseAccount: code.optional(), impairmentAccount: code.optional(), gainAccount: code.optional(), lossAccount: code.optional(),
    })
    .strict();

export const ErpAssetDraftBody = z
    .object({
        commandId, label, classId: id,
        source: z.discriminatedUnion('kind', [
            z.object({ kind: z.literal('SUPPLIER_BILL'), billId: id }).strict(),
            z.object({ kind: z.literal('JOURNAL'), journalId: id, accountCode: code }).strict(),
            z.object({ kind: z.literal('OPENING'), openingPeriod: periodCode }).strict(),
        ]),
        reference: ref, itAssetId: id.nullish(), acquiredOn: day, inServiceOn: day, taxRegime: z.enum(ASSET_TAX_REGIMES).optional(),
        components: z
            .array(
                z
                    .object({
                        label, cost: amountMinor, lifeMonths: months.optional(), residual: amountMinor.optional(), taxRateBp: z.number().int().min(1).max(10000).optional(),
                        priorBook: amountMinor.optional(), priorTax: amountMinor.optional(),
                    })
                    .strict()
                    .transform(({ cost, residual, priorBook, priorTax, ...c }) => ({ ...c, costMinor: cost, residualMinor: residual, priorBookMinor: priorBook, priorTaxMinor: priorTax })),
            )
            .min(1).max(20),
        shares: z.array(share).max(20).optional(),
    })
    .strict();

export const ErpAssetStepBody = z.object({ expectedVersion: version }).strict();
export const ErpAssetCloseBody = z.object({ expectedVersion: version, closedCode }).strict();
export const ErpAssetApproveBody = z.object({ expectedVersion: version, entryDate: day.optional() }).strict();

const componentNo = z.number().int().min(1).max(20);
export const ErpAssetEventBody = z
    .object({
        commandId, effectiveOn: day, reference: ref,
        change: z.discriminatedUnion('kind', [
            z.object({ kind: z.literal('TRANSFER'), shares: z.array(share).max(20) }).strict(),
            z.object({
                kind: z.literal('IMPAIRMENT'),
                components: z.array(z.object({ componentNo, amount: amountMinor }).strict().transform((c) => ({ componentNo: c.componentNo, amountMinor: c.amount }))).min(1).max(20),
            }).strict(),
            z.object({
                kind: z.literal('ESTIMATE'),
                components: z
                    .array(z.object({ componentNo, remainingLifeMonths: months, residual: amountMinor }).strict().transform(({ residual, ...c }) => ({ ...c, residualMinor: residual })))
                    .min(1).max(20),
            }).strict(),
            z.object({ kind: z.literal('DISPOSAL'), proceeds: amountMinor, proceedsAccount: code.nullish() }).strict()
                .transform(({ proceeds, ...c }) => ({ ...c, proceedsMinor: proceeds })),
        ]),
    })
    .strict();

export const ErpAssetListQuery = z
    .object({ assetStatus: z.enum(ASSET_STATUSES).optional(), classId: id.optional(), itAssetId: id.optional(), search: z.string().max(100).optional(), cursor, limit })
    .strict();
export const ErpAssetPageQuery = z.object({ cursor, limit }).strict();
export const ErpAssetRollForwardQuery = z.object({ fromPeriod: periodCode, toPeriod: periodCode.optional() }).strict();
export const ErpAssetExportQuery = z.object({ periodCode }).strict();

export const ErpDepreciationPrepareBody = z.object({ commandId, periodCode }).strict();
export const ErpDepreciationListQuery = z.object({ periodCode: periodCode.optional(), runStatus: z.enum(DEPRECIATION_RUN_STATUSES).optional(), cursor, limit }).strict();
