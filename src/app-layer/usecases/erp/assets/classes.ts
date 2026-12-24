/**
 * Classes of fixed assets (Inflect Business P18.1): the accounts an asset of
 * a class is kept on, its usual life and its tax category.
 *
 * An asset keeps the accounts its class had when it was drafted, so a changed
 * class moves no asset already in the register. The six accounts are posting
 * accounts of the book that no subledger keeps, and an account that holds the
 * cost of one class never holds what another has written off, or the month's
 * reconciliation could not tell them apart.
 *
 * A class has no stored command id: its code is the key. The same class sent
 * again answers with the one there is.
 *
 * @module usecases/erp/assets/classes
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { ASSET_ACCOUNT_FIELDS, type AssetAccounts } from '@/lib/erp/assets/register';
import { isTaxAssetCategory, type TaxAssetCategory } from '@/lib/erp/assets/tax-ruleset';
import { assertErp, assertErpPerson, erpStaleVersion, isErpRecordId } from '../policy';
import { lockTaxBook, readTaxBook } from '../tax-support';
import { assertAssetAccounts, audit, cleanAccountCode, cleanAssetLabel, cleanMonths } from './support';

/** The most classes one book keeps. */
export const ASSET_CLASSES_MAX = 200;
const CLASS_CODE = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;

export const assetClassSelect = {
    id: true, bookId: true, code: true, label: true, costAccount: true, accumulatedAccount: true, expenseAccount: true, impairmentAccount: true,
    gainAccount: true, lossAccount: true, usefulLifeMonths: true, taxCategory: true, classStatus: true, version: true,
} satisfies Prisma.ErpAssetClassSelect;
export type AssetClassRow = Prisma.ErpAssetClassGetPayload<{ select: typeof assetClassSelect }>;

export interface AssetClassInput extends AssetAccounts {
    code: string;
    label: string;
    usefulLifeMonths: number;
    taxCategory: TaxAssetCategory;
}

export interface AssetClassChange extends Partial<Omit<AssetClassInput, 'code'>> {
    expectedVersion: number;
    /** A retired class takes no new asset. It is final. */
    retire?: boolean;
}

export function accountsOf(row: AssetAccounts): AssetAccounts {
    return {
        costAccount: row.costAccount, accumulatedAccount: row.accumulatedAccount, expenseAccount: row.expenseAccount, impairmentAccount: row.impairmentAccount,
        gainAccount: row.gainAccount, lossAccount: row.lossAccount,
    };
}

async function assertAccounts(db: PrismaTx, ctx: RequestContext, bookId: string, accounts: AssetAccounts, exceptId?: string): Promise<void> {
    const shared = ['COST_CENTER', 'DEPARTMENT'];
    await assertAssetAccounts(db, ctx, bookId, ASSET_ACCOUNT_FIELDS.map((field) => ({
        field, code: accounts[field], ...(field === 'expenseAccount' || field === 'impairmentAccount' ? { mayAskFor: shared } : {}),
    })));
    const others = [accounts.expenseAccount, accounts.impairmentAccount, accounts.gainAccount, accounts.lossAccount];
    if (accounts.costAccount === accounts.accumulatedAccount || others.includes(accounts.costAccount) || others.includes(accounts.accumulatedAccount)) {
        throw badRequest('The cost and the accumulated depreciation each have an account of their own.', { reason: 'ERP_ASSET_ACCOUNTS_MIXED' });
    }
    const crossed = await db.erpAssetClass.findFirst({
        where: {
            tenantId: ctx.tenantId, bookId, ...(exceptId ? { id: { not: exceptId } } : {}),
            OR: [{ accumulatedAccount: accounts.costAccount }, { costAccount: accounts.accumulatedAccount }],
        },
        select: { code: true },
    });
    if (crossed) throw badRequest('Another class keeps the opposite figure on this account.', { reason: 'ERP_ASSET_ACCOUNTS_MIXED', classCode: crossed.code });
    // An asset keeps the accounts its class had when it was drafted, so the classes as they stand now are not enough.
    const kept = await db.fixedAsset.findFirst({
        where: {
            tenantId: ctx.tenantId, bookId, assetStatus: { notIn: ['REJECTED', 'WITHDRAWN'] },
            OR: [
                { accountsJson: { path: ['accumulatedAccount'], equals: accounts.costAccount } },
                { accountsJson: { path: ['costAccount'], equals: accounts.accumulatedAccount } },
            ],
        },
        select: { assetNumber: true },
    });
    if (kept) throw badRequest('An asset in the register keeps the opposite figure on this account.', { reason: 'ERP_ASSET_ACCOUNTS_MIXED', assetNumber: kept.assetNumber });
}

function cleanAccounts(input: AssetAccounts): AssetAccounts {
    return {
        costAccount: cleanAccountCode(input.costAccount, 'costAccount'), accumulatedAccount: cleanAccountCode(input.accumulatedAccount, 'accumulatedAccount'),
        expenseAccount: cleanAccountCode(input.expenseAccount, 'expenseAccount'), impairmentAccount: cleanAccountCode(input.impairmentAccount, 'impairmentAccount'),
        gainAccount: cleanAccountCode(input.gainAccount, 'gainAccount'), lossAccount: cleanAccountCode(input.lossAccount, 'lossAccount'),
    };
}

function cleanCategory(value: unknown): TaxAssetCategory {
    if (!isTaxAssetCategory(value)) throw badRequest('A tax category is I to VII.', { reason: 'ERP_FIELD_INVALID', field: 'taxCategory' });
    return value;
}

export async function createErpAssetClass(ctx: RequestContext, bookId: string, input: AssetClassInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpAssetClass', bookId);
    const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
    if (!CLASS_CODE.test(code)) throw badRequest('A class code is 1 to 20 capitals, digits, - or _.', { reason: 'ERP_FIELD_INVALID', field: 'code' });
    const content = { ...cleanAccounts(input), label: cleanAssetLabel(input.label), usefulLifeMonths: cleanMonths(input.usefulLifeMonths, 'usefulLifeMonths'), taxCategory: cleanCategory(input.taxCategory) };
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const existing = await db.erpAssetClass.findFirst({ where: { tenantId: ctx.tenantId, bookId, code }, select: assetClassSelect });
        if (existing) {
            const same = (Object.keys(content) as Array<keyof typeof content>).every((k) => existing[k] === content[k]);
            if (same) return { ...existing, replayed: true };
            throw new ConflictError('A class with this code exists already.', { reason: 'ERP_ASSET_CLASS_TAKEN', classId: existing.id });
        }
        if ((await db.erpAssetClass.count({ where: { tenantId: ctx.tenantId, bookId } })) >= ASSET_CLASSES_MAX) {
            throw new ConflictError('This book has as many asset classes as it may keep.', { reason: 'ERP_ASSET_CLASS_LIMIT' });
        }
        await assertAccounts(db, ctx, bookId, content);
        const created = await db.erpAssetClass.create({ data: { ...content, tenantId: ctx.tenantId, bookId, code, createdByUserId: ctx.userId as string }, select: assetClassSelect });
        await logEvent(db, ctx, {
            action: 'ERP_ASSET_CLASS_CREATED', entityType: 'ErpAssetClass', entityId: created.id,
            detailsJson: audit('erp_asset_class_created', { bookId, code, ...accountsOf(created), usefulLifeMonths: created.usefulLifeMonths, taxCategory: created.taxCategory }),
        });
        return { ...created, replayed: false };
    });
}

export async function updateErpAssetClass(ctx: RequestContext, bookId: string, classId: string, change: AssetClassChange) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpAssetClass', classId);
    if (!isErpRecordId(classId)) throw notFound('Asset class not found.');
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const row = await db.erpAssetClass.findFirst({ where: { id: classId, tenantId: ctx.tenantId, bookId }, select: assetClassSelect });
        if (!row) throw notFound('Asset class not found.');
        const next = {
            ...cleanAccounts({ ...accountsOf(row), ...withoutUndefined(change) }),
            label: change.label === undefined ? row.label : cleanAssetLabel(change.label),
            usefulLifeMonths: change.usefulLifeMonths === undefined ? row.usefulLifeMonths : cleanMonths(change.usefulLifeMonths, 'usefulLifeMonths'),
            taxCategory: change.taxCategory === undefined ? row.taxCategory : cleanCategory(change.taxCategory),
            classStatus: change.retire ? 'RETIRED' : row.classStatus,
        };
        const same = (Object.keys(next) as Array<keyof typeof next>).every((k) => row[k] === next[k]);
        if (same && (row.version === change.expectedVersion || row.version === change.expectedVersion + 1)) return { ...row, replayed: true };
        if (row.version !== change.expectedVersion) throw erpStaleVersion('asset class', row);
        if (row.classStatus === 'RETIRED') throw new ConflictError('A retired class does not change.', { reason: 'ERP_ASSET_CLASS_RETIRED' });
        await assertAccounts(db, ctx, bookId, next, row.id);
        const moved = await db.erpAssetClass.updateMany({ where: { id: row.id, tenantId: ctx.tenantId, version: row.version }, data: { ...next, version: row.version + 1 } });
        if (moved.count !== 1) throw erpStaleVersion('asset class', row);
        await logEvent(db, ctx, {
            action: 'ERP_ASSET_CLASS_CHANGED', entityType: 'ErpAssetClass', entityId: row.id,
            detailsJson: audit('erp_asset_class_changed', { bookId, code: row.code, version: row.version + 1, classStatus: next.classStatus, ...accountsOf(next), usefulLifeMonths: next.usefulLifeMonths, taxCategory: next.taxCategory }),
        });
        return { ...row, ...next, version: row.version + 1, replayed: false };
    });
}

function withoutUndefined(change: AssetClassChange): Partial<AssetAccounts> {
    return Object.fromEntries(ASSET_ACCOUNT_FIELDS.filter((f) => change[f] !== undefined).map((f) => [f, change[f]]));
}

export async function listErpAssetClasses(ctx: RequestContext, bookId: string) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        return { classes: await db.erpAssetClass.findMany({ where: { tenantId: ctx.tenantId, bookId }, select: assetClassSelect, orderBy: { code: 'asc' }, take: ASSET_CLASSES_MAX }) };
    });
}
