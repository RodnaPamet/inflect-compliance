/**
 * Fixed assets, from a purchase to the register (Inflect Business P18.1).
 *
 * One person drafts an asset and submits it; `capitalize.ts` approves it. A
 * draft states everything at once: its components, their lives and residual
 * values, the tax rates and who carries the cost. The schedules are written
 * with it and frozen under its content hash, and count once another person
 * approves. Nothing in a draft is edited: it is withdrawn and drafted again.
 *
 * The record of the same thing in the IT register is kept by its plain id and
 * not checked: ERP may not read another module's register.
 *
 * @module usecases/erp/assets/assets
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, EURO_CHANGEOVER_DATE } from '@/lib/erp/books';
import { ERP_MAX_MINOR } from '@/lib/erp/ledger';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { firstBookPeriod, firstTaxPeriod, type AssetShare } from '@/lib/erp/assets/depreciation';
import { ASSET_ACCOUNT_FIELDS, type AssetAccounts } from '@/lib/erp/assets/register';
import { ASSET_TAX_RULESET, isAssetTaxRegime, taxTermsFor, type AssetTaxRegime, type TaxAssetCategory } from '@/lib/erp/assets/tax-ruleset';
import { assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion, isErpRecordId } from '../policy';
import { asJson, cleanPeriodCode, cleanTaxRef, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { accountsOf, assetClassSelect, type AssetClassRow } from './classes';
import { assertWithinSource, resolveAssetSource, type AssetSource } from './sources';
import {
    ASSET_CLOSED_CODES, ASSET_COMPONENTS_MAX, ASSET_CURRENCY, assertAssetAccounts, assertShares, assetEventIds, audit, cleanAccountCode, cleanAssetLabel, cleanDay, cleanMinor,
    assertNoJournalStands, cleanMonths, cleanShares, refuseBeforeEuro, refuseSelfApproval, type AssetClosedCode, type AssetShareInput,
} from './support';
import { approvedAloneInTx } from '../close/approver';

export const assetSelect = {
    id: true, bookId: true, assetNumber: true, label: true, classId: true, currency: true, sourceKind: true, sourceBillId: true, sourceJournalId: true, sourceAccount: true,
    sourceReference: true, itAssetId: true, acquiredOn: true, inServiceOn: true, costMinor: true, accountsJson: true, assetStatus: true, contentHash: true,
    capitalizationJournalId: true, preparedByUserId: true, submittedAt: true, approvedByUserId: true, approvedAlone: true, approvedAt: true, disposedOn: true, closedCode: true, closedByUserId: true,
    closedAt: true, commandHash: true, version: true, createdAt: true,
    assetClass: { select: { code: true, label: true, taxCategory: true } },
} satisfies Prisma.FixedAssetSelect;
export type AssetRow = Prisma.FixedAssetGetPayload<{ select: typeof assetSelect }>;

export function assetView(a: AssetRow) {
    const { accountsJson, commandHash: _commandHash, costMinor, acquiredOn, inServiceOn, disposedOn, ...rest } = a;
    return {
        ...rest, costMinor: String(costMinor), accounts: accountsJson as unknown as AssetAccounts,
        acquiredOn: dateAsDay(acquiredOn), inServiceOn: dateAsDay(inServiceOn), disposedOn: disposedOn ? dateAsDay(disposedOn) : null,
    };
}
export type ErpAssetView = ReturnType<typeof assetView>;

export async function readAssetInTx(db: PrismaTx, ctx: RequestContext, bookId: string, assetId: string): Promise<AssetRow> {
    if (!isErpRecordId(assetId)) throw notFound('Fixed asset not found.');
    const row = await db.fixedAsset.findFirst({ where: { id: assetId, tenantId: ctx.tenantId, bookId }, select: assetSelect });
    if (!row) throw notFound('Fixed asset not found.');
    return row;
}

export interface AssetComponentInput {
    label: string;
    costMinor: number;
    /** Months of life; for an opening record the months left. The class's life when absent. */
    lifeMonths?: number;
    residualMinor?: number;
    /** The annual tax rate in basis points; the category's cap when absent. */
    taxRateBp?: number;
    /** An opening record only: written off before the register takes over. */
    priorBookMinor?: number;
    priorTaxMinor?: number;
}

export interface AssetDraftInput {
    commandId: string;
    label: string;
    classId: string;
    source:
        | { kind: 'SUPPLIER_BILL'; billId: string }
        | { kind: 'JOURNAL'; journalId: string; accountCode: string }
        | { kind: 'OPENING'; openingPeriod: string };
    /** The document a reader would look for: an invoice, a protocol, a card in the old register. */
    reference: string;
    itAssetId?: string | null;
    acquiredOn: string;
    inServiceOn: string;
    /** The rule the tax rate is taken under; the category's own when absent. */
    taxRegime?: AssetTaxRegime;
    components: AssetComponentInput[];
    shares?: AssetShareInput[];
}

interface PlannedComponent {
    componentNo: number;
    label: string;
    costMinor: number;
    book: { depreciableMinor: number; residualMinor: number; lifeMonths: number; priorMinor: number; firstPeriod: string };
    tax: { depreciableMinor: number; annualRateBp: number; rateThroughPeriod: string | null; laterRateBp: number | null; priorMinor: number; firstPeriod: string };
}

/** What was typed, cleaned, before anything of the book is read. */
function cleanDraft(input: AssetDraftInput) {
    const acquiredOn = cleanDay(input.acquiredOn, 'acquiredOn');
    const inServiceOn = cleanDay(input.inServiceOn, 'inServiceOn');
    if (inServiceOn < acquiredOn) throw badRequest('An asset is put in service on or after the day it was acquired.', { reason: 'ERP_ASSET_DATES', field: 'inServiceOn' });
    let source: AssetSource;
    let openingPeriod: string | null = null;
    if (input.source.kind === 'OPENING') {
        openingPeriod = cleanPeriodCode(input.source.openingPeriod, 'openingPeriod');
        refuseBeforeEuro(`${openingPeriod}-01`, 'openingPeriod');
        if (inServiceOn.slice(0, 7) >= openingPeriod) throw badRequest('An opening record is of an asset in service before its opening month.', { reason: 'ERP_ASSET_DATES', field: 'inServiceOn' });
        source = { kind: 'OPENING', billId: null, journalId: null, account: null };
    } else {
        refuseBeforeEuro(acquiredOn, 'acquiredOn');
        source = input.source.kind === 'SUPPLIER_BILL'
            ? { kind: 'SUPPLIER_BILL', billId: input.source.billId, journalId: null, account: null }
            : { kind: 'JOURNAL', billId: null, journalId: input.source.journalId, account: cleanAccountCode(input.source.accountCode, 'accountCode') };
    }
    if (input.components.length < 1 || input.components.length > ASSET_COMPONENTS_MAX) throw badRequest('An asset has 1 to 20 components.', { reason: 'ERP_FIELD_INVALID', field: 'components' });
    const components = input.components.map((c) => {
        const costMinor = cleanMinor(c.costMinor, 'costMinor', 1);
        const residualMinor = cleanMinor(c.residualMinor ?? 0, 'residualMinor', 0);
        const priorBookMinor = cleanMinor(c.priorBookMinor ?? 0, 'priorBookMinor', 0);
        const priorTaxMinor = cleanMinor(c.priorTaxMinor ?? 0, 'priorTaxMinor', 0);
        if (!openingPeriod && (priorBookMinor > 0 || priorTaxMinor > 0)) throw badRequest('Only an opening record states earlier depreciation.', { reason: 'ERP_ASSET_PRIOR_DEPRECIATION', field: 'priorBookMinor' });
        if (residualMinor + priorBookMinor > costMinor || priorTaxMinor > costMinor) {
            throw badRequest('The residual value and earlier depreciation are more than the cost.', { reason: 'ERP_ASSET_ABOVE_COST', field: 'residualMinor' });
        }
        if (openingPeriod && c.lifeMonths === undefined) throw badRequest('An opening record states the months of life left.', { reason: 'ERP_FIELD_INVALID', field: 'lifeMonths' });
        return {
            label: cleanAssetLabel(c.label, 'components'), costMinor, residualMinor, priorBookMinor, priorTaxMinor,
            lifeMonths: c.lifeMonths === undefined ? null : cleanMonths(c.lifeMonths, 'lifeMonths'), taxRateBp: c.taxRateBp ?? null,
        };
    });
    if (input.itAssetId && !isErpRecordId(input.itAssetId)) throw badRequest('An IT asset is named by its id.', { reason: 'ERP_FIELD_INVALID', field: 'itAssetId' });
    if (input.taxRegime !== undefined && !isAssetTaxRegime(input.taxRegime)) throw badRequest('This tax rule is not one the register knows.', { reason: 'ERP_FIELD_INVALID', field: 'taxRegime' });
    const costMinor = components.reduce((n, c) => n + c.costMinor, 0);
    if (costMinor > ERP_MAX_MINOR) throw badRequest('The components add up to more than one journal line takes.', { reason: 'ERP_FIELD_INVALID', field: 'components' });
    return {
        label: cleanAssetLabel(input.label), reference: cleanTaxRef(input.reference, 'reference'), source, openingPeriod, acquiredOn, inServiceOn, components, costMinor,
        itAssetId: input.itAssetId ? input.itAssetId : null, ...(input.taxRegime && input.taxRegime !== 'ORDINARY' ? { taxRegime: input.taxRegime } : {}),
        shares: cleanShares(input.shares), fromPeriod: openingPeriod ?? inServiceOn.slice(0, 7),
    };
}
type CleanDraft = ReturnType<typeof cleanDraft>;

function planComponents(d: CleanDraft, assetClass: AssetClassRow): PlannedComponent[] {
    const regime: AssetTaxRegime = d.taxRegime ?? 'ORDINARY';
    const firstPeriod = d.openingPeriod ?? firstTaxPeriod(d.inServiceOn);
    return d.components.map((c, i) => {
        const rate = taxTermsFor({ category: assetClass.taxCategory as TaxAssetCategory, statedBp: c.taxRateBp, regime, acquiredOn: d.acquiredOn, inServiceOn: d.inServiceOn, firstPeriod });
        if ('refused' in rate) {
            const details = { reason: 'ERP_ASSET_TAX_RATE', refusal: rate.refused, capBp: rate.capBp, taxCategory: assetClass.taxCategory, componentNo: i + 1 };
            if (rate.refused === 'RATE_REQUIRED') throw badRequest('This tax category has no single rate. State the annual rate.', details);
            if (rate.refused === 'REGIME_NOT_FOR_IT') throw badRequest('This higher tax rate is for other assets: read its category and days.', { ...details, taxRegime: regime });
            throw badRequest('The annual tax rate is above what the category allows, or not a rate.', details);
        }
        return {
            componentNo: i + 1, label: c.label, costMinor: c.costMinor,
            book: {
                depreciableMinor: c.costMinor - c.residualMinor - c.priorBookMinor, residualMinor: c.residualMinor, lifeMonths: c.lifeMonths ?? assetClass.usefulLifeMonths,
                priorMinor: c.priorBookMinor, firstPeriod: d.openingPeriod ?? firstBookPeriod(d.inServiceOn),
            },
            tax: { depreciableMinor: c.costMinor - c.priorTaxMinor, annualRateBp: rate.rateBp, rateThroughPeriod: rate.throughPeriod, laterRateBp: rate.laterRateBp, priorMinor: c.priorTaxMinor, firstPeriod },
        };
    });
}

/** The class as it must stand for an asset to use it. */
export async function readUsableClass(db: PrismaTx, ctx: RequestContext, bookId: string, classId: string): Promise<AssetClassRow> {
    const assetClass = isErpRecordId(classId) ? await db.erpAssetClass.findFirst({ where: { id: classId, tenantId: ctx.tenantId, bookId }, select: assetClassSelect }) : null;
    if (!assetClass) throw notFound('Asset class not found.');
    if (assetClass.classStatus !== 'ACTIVE') throw new ConflictError('This asset class is retired.', { reason: 'ERP_ASSET_CLASS_RETIRED' });
    return assetClass;
}

/** The accounts a register asset posts on, still what the ledger takes. */
export async function assertPostableAccounts(db: PrismaTx, ctx: RequestContext, bookId: string, accounts: AssetAccounts, sourceAccount: string | null, shares: readonly AssetShare[]): Promise<void> {
    await assertAssetAccounts(db, ctx, bookId, [
        ...ASSET_ACCOUNT_FIELDS.map((field) => ({ field, code: accounts[field], ...(field === 'expenseAccount' || field === 'impairmentAccount' ? { mayAskFor: ['COST_CENTER', 'DEPARTMENT'] } : {}) })),
        ...(sourceAccount && sourceAccount !== accounts.costAccount ? [{ field: 'sourceAccount', code: sourceAccount }] : []),
    ]);
    if (sourceAccount !== null && sourceAccount === accounts.accumulatedAccount) {
        throw badRequest('A purchase never stands on the accumulated depreciation account.', { reason: 'ERP_ASSET_ACCOUNTS_MIXED', field: 'sourceAccount' });
    }
    await assertShares(db, ctx, bookId, shares, [accounts.expenseAccount]);
}

/** `precondition` is asked under the book's lock, before anything is written. */
export async function draftErpAsset(ctx: RequestContext, bookId: string, input: AssetDraftInput, precondition?: (db: PrismaTx) => Promise<void>) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const d = cleanDraft(input);
    const commandHash = erpFingerprint({ command: 'asset.draft', bookId, by: ctx.userId, classId: input.classId, ...d });
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        await precondition?.(db);
        const earlier = await db.fixedAsset.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: assetSelect });
        if (earlier) {
            if (earlier.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...assetView(earlier), replayed: true };
        }
        const assetClass = await readUsableClass(db, ctx, bookId, input.classId);
        const accounts = accountsOf(assetClass);
        const resolved = await resolveAssetSource(db, ctx, bookId, d.source);
        const sourceAccount = resolved?.account ?? null;
        await assertPostableAccounts(db, ctx, bookId, accounts, sourceAccount, d.shares);
        await assertWithinSource(db, ctx, bookId, d.source, resolved, d.costMinor);
        const components = planComponents(d, assetClass);
        const contentHash = contentHashOf({
            bookId, classId: assetClass.id, accounts, label: d.label, source: { ...d.source, account: sourceAccount }, reference: d.reference, itAssetId: d.itAssetId,
            acquiredOn: d.acquiredOn, inServiceOn: d.inServiceOn, costMinor: d.costMinor, components, shares: d.shares, fromPeriod: d.fromPeriod,
            taxCategory: assetClass.taxCategory, taxRuleset: ASSET_TAX_RULESET.version, taxRegime: d.taxRegime ?? 'ORDINARY',
        });
        const newest = await db.fixedAsset.aggregate({ where: { tenantId: ctx.tenantId, bookId }, _max: { assetNumber: true } });
        const scope = { tenantId: ctx.tenantId };
        const created = await db.fixedAsset.create({
            data: {
                ...scope, bookId, assetNumber: (newest._max.assetNumber ?? 0) + 1, label: d.label, classId: assetClass.id, currency: ASSET_CURRENCY, sourceKind: d.source.kind,
                sourceBillId: d.source.billId, sourceJournalId: d.source.journalId, sourceAccount, sourceReference: d.reference, itAssetId: d.itAssetId,
                acquiredOn: dayAsDate(d.acquiredOn), inServiceOn: dayAsDate(d.inServiceOn), costMinor: d.costMinor, accountsJson: asJson(accounts), contentHash,
                preparedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: { id: true },
        });
        await db.fixedAssetComponent.createMany({ data: components.map((c) => ({ ...scope, assetId: created.id, componentNo: c.componentNo, label: c.label, costMinor: c.costMinor })) });
        const stored = await db.fixedAssetComponent.findMany({ where: { ...scope, assetId: created.id }, select: { id: true, componentNo: true }, take: ASSET_COMPONENTS_MAX });
        const idOf = new Map(stored.map((c) => [c.componentNo, c.id]));
        await db.fixedAssetSchedule.createMany({
            data: components.flatMap((c) => {
                const own = { ...scope, assetId: created.id, componentId: idOf.get(c.componentNo) as string, revision: 1, depreciationMethod: 'STRAIGHT_LINE' };
                return [
                    { ...own, schedulePurpose: 'BOOK', depreciableMinor: c.book.depreciableMinor, residualMinor: c.book.residualMinor, lifeMonths: c.book.lifeMonths, priorDepreciatedMinor: c.book.priorMinor, firstPeriod: c.book.firstPeriod },
                    {
                        ...own, schedulePurpose: 'TAX', depreciableMinor: c.tax.depreciableMinor, residualMinor: 0, annualRateBp: c.tax.annualRateBp, taxCategory: assetClass.taxCategory,
                        taxRegime: d.taxRegime ?? 'ORDINARY', rateThroughPeriod: c.tax.rateThroughPeriod, laterRateBp: c.tax.laterRateBp, rulesetVersion: ASSET_TAX_RULESET.version, priorDepreciatedMinor: c.tax.priorMinor, firstPeriod: c.tax.firstPeriod,
                    },
                ];
            }),
        });
        await db.fixedAssetAllocation.create({ data: { ...scope, assetId: created.id, revision: 1, fromPeriod: d.fromPeriod, sharesJson: asJson(d.shares) } });
        const row = await readAssetInTx(db, ctx, bookId, created.id);
        await logEvent(db, ctx, {
            action: 'ERP_ASSET_DRAFTED', entityType: 'FixedAsset', entityId: row.id,
            detailsJson: audit('erp_asset_drafted', { bookId, assetNumber: row.assetNumber, classId: row.classId, sourceKind: row.sourceKind, costMinor: String(row.costMinor), components: components.length, contentHash }),
        });
        return { ...assetView(row), replayed: false };
    });
}

/** The day an opening record or a purchase can first be on the euro ledger. */
export function earliestEntryDay(asset: Pick<AssetRow, 'acquiredOn'>, postedOn: string | null): string {
    return [dateAsDay(asset.acquiredOn), postedOn ?? EURO_CHANGEOVER_DATE, EURO_CHANGEOVER_DATE].sort().at(-1) as string;
}

export function sourceOf(a: AssetRow): AssetSource {
    return { kind: a.sourceKind as AssetSource['kind'], billId: a.sourceBillId, journalId: a.sourceJournalId, account: a.sourceAccount };
}

export async function moveAsset(db: PrismaTx, ctx: RequestContext, asset: AssetRow, data: Prisma.FixedAssetUncheckedUpdateManyInput): Promise<AssetRow> {
    const moved = await db.fixedAsset.updateMany({ where: { id: asset.id, tenantId: ctx.tenantId, version: asset.version, assetStatus: asset.assetStatus }, data: { ...data, version: asset.version + 1 } });
    if (moved.count !== 1) throw erpStaleVersion('fixed asset', assetView(asset));
    return readAssetInTx(db, ctx, asset.bookId, asset.id);
}

/** Send a draft to be approved. What it takes from its source counts from here on. */
export async function submitErpAsset(ctx: RequestContext, bookId: string, assetId: string, input: { expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'FixedAsset', assetId);
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const a = await readAssetInTx(db, ctx, bookId, assetId);
        if (a.assetStatus === 'PENDING_APPROVAL' && a.version === input.expectedVersion + 1) return { ...assetView(a), replayed: true };
        if (a.assetStatus !== 'DRAFT') throw new ConflictError('The asset is not at this step.', { reason: 'ERP_ASSET_STATE', assetStatus: a.assetStatus });
        if (a.version !== input.expectedVersion) throw erpStaleVersion('fixed asset', assetView(a));
        const source = sourceOf(a);
        await assertWithinSource(db, ctx, bookId, source, await resolveAssetSource(db, ctx, bookId, source), a.costMinor, a.id);
        const row = await moveAsset(db, ctx, a, { assetStatus: 'PENDING_APPROVAL', submittedAt: now });
        await logEvent(db, ctx, { action: 'ERP_ASSET_SUBMITTED', entityType: 'FixedAsset', entityId: row.id, detailsJson: audit('erp_asset_submitted', { bookId, assetNumber: row.assetNumber, contentHash: row.contentHash, version: row.version }) });
        return { ...assetView(row), replayed: false };
    });
}

async function closeAsset(ctx: RequestContext, bookId: string, assetId: string, input: { expectedVersion: number; closedCode: string }, now: Date, to: 'WITHDRAWN' | 'REJECTED') {
    const closedCode: AssetClosedCode = oneOf(input.closedCode, ASSET_CLOSED_CODES, 'closedCode');
    const outcome = await runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const a = await readAssetInTx(db, ctx, bookId, assetId);
        if (a.assetStatus === to && a.version === input.expectedVersion + 1 && a.closedByUserId === ctx.userId && a.closedCode === closedCode) return { row: a, replayed: true };
        if (a.assetStatus !== 'PENDING_APPROVAL' && !(to === 'WITHDRAWN' && a.assetStatus === 'DRAFT')) {
            throw new ConflictError('The asset is not at this step.', { reason: 'ERP_ASSET_STATE', assetStatus: a.assetStatus });
        }
        if (a.version !== input.expectedVersion) throw erpStaleVersion('fixed asset', assetView(a));
        if (to === 'REJECTED' && (await approvedAloneInTx(db, ctx, bookId, a.preparedByUserId)) === null) return 'SELF' as const;
        await assertNoJournalStands(db, ctx.tenantId, bookId, assetEventIds.capitalisation(a.id));
        const row = await moveAsset(db, ctx, a, { assetStatus: to, closedCode, closedByUserId: ctx.userId, closedAt: now });
        await logEvent(db, ctx, {
            action: to === 'WITHDRAWN' ? 'ERP_ASSET_WITHDRAWN' : 'ERP_ASSET_REJECTED', entityType: 'FixedAsset', entityId: row.id,
            detailsJson: audit(to === 'WITHDRAWN' ? 'erp_asset_withdrawn' : 'erp_asset_rejected', { bookId, assetNumber: row.assetNumber, closedCode, version: row.version }),
        });
        return { row, replayed: false };
    });
    if (outcome === 'SELF') return refuseSelfApproval(ctx, 'FixedAsset', assetId);
    return { ...assetView(outcome.row), replayed: outcome.replayed };
}

/** Take back a draft or a submitted asset. */
export async function withdrawErpAsset(ctx: RequestContext, bookId: string, assetId: string, input: { expectedVersion: number; closedCode: string }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'FixedAsset', assetId);
    return closeAsset(ctx, bookId, assetId, input, now, 'WITHDRAWN');
}

/** Refuse a submitted asset. */
export async function rejectErpAsset(ctx: RequestContext, bookId: string, assetId: string, input: { expectedVersion: number; closedCode: string }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'FixedAsset', assetId);
    return closeAsset(ctx, bookId, assetId, input, now, 'REJECTED');
}
