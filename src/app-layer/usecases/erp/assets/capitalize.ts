/**
 * Approving an asset into the register (Inflect Business P18.1): another
 * person approves what was drafted, and the purchase moves from the account
 * it was booked to onto the asset's cost account.
 *
 * The journal is posted first, in the ledger's own transaction, and the asset
 * is stamped with it afterwards. When something stops in between, the asset
 * still waits for approval, nothing but approving it again is allowed, and
 * that finds the posted journal and finishes. A purchase already booked to
 * the cost account, and an opening record, post nothing.
 *
 * @module usecases/erp/assets/capitalize
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import type { AssetShare } from '@/lib/erp/assets/depreciation';
import { ASSET_ACCOUNT_FIELDS, creditLine, debitLine, mergePostingLines, type AssetAccounts, type AssetPostingLine } from '@/lib/erp/assets/register';
import { assertErpPerson, erpStaleVersion } from '../policy';
import { lockTaxBook, readTaxBook } from '../tax-support';
import { assertPostableAccounts, assetView, earliestEntryDay, moveAsset, readAssetInTx, readUsableClass, sourceOf, type AssetRow } from './assets';
import { assertWithinSource, resolveAssetSource } from './sources';
import { assetEventIds, assertPeriodOpen, audit, cleanDay, journalToFinishInTx, postAssetJournal, refuseSelfApproval } from './support';
import { approvedAloneInTx } from '../close/approver';

interface Capitalisation {
    lines: AssetPostingLine[];
    entryDate: string;
}

/** The month an opening record is the register's from. */
async function openingPeriodOf(db: PrismaTx, ctx: RequestContext, assetId: string): Promise<string> {
    const first = await db.fixedAssetSchedule.findFirstOrThrow({ where: { tenantId: ctx.tenantId, assetId, schedulePurpose: 'BOOK', revision: 1 }, select: { firstPeriod: true } });
    return first.firstPeriod;
}

/** Everything the approval rests on, read now. Null when nothing is posted. */
async function planCapitalisation(db: PrismaTx, ctx: RequestContext, a: AssetRow, askedDay: string | null): Promise<Capitalisation | null> {
    const assetClass = await readUsableClass(db, ctx, a.bookId, a.classId);
    const accounts = a.accountsJson as unknown as AssetAccounts;
    if (ASSET_ACCOUNT_FIELDS.some((f) => assetClass[f] !== accounts[f])) {
        throw new ConflictError('The class\'s accounts changed since this was drafted. Withdraw it and draft it again.', { reason: 'ERP_ASSET_CLASS_CHANGED' });
    }
    const allocation = await db.fixedAssetAllocation.findFirst({ where: { tenantId: ctx.tenantId, assetId: a.id, revision: 1 }, select: { sharesJson: true } });
    await assertPostableAccounts(db, ctx, a.bookId, accounts, a.sourceAccount, (allocation?.sharesJson ?? []) as unknown as AssetShare[]);
    const source = sourceOf(a);
    const resolved = await resolveAssetSource(db, ctx, a.bookId, source);
    if (resolved && resolved.account !== a.sourceAccount) {
        throw new ConflictError('The purchase stands on another account now. Withdraw this and draft it again.', { reason: 'ERP_ASSET_SOURCE_CHANGED' });
    }
    await assertWithinSource(db, ctx, a.bookId, source, resolved, a.costMinor, a.id);
    if (!resolved || resolved.account === accounts.costAccount) {
        if (askedDay !== null) throw badRequest('This asset posts no journal, so it takes no entry date.', { reason: 'ERP_ASSET_NO_ENTRY', field: 'entryDate' });
        // The register holds it from this month on, so the month is still open.
        await assertPeriodOpen(db, ctx, a.bookId, resolved ? resolved.postedOn.slice(0, 7) : await openingPeriodOf(db, ctx, a.id));
        return null;
    }
    const earliest = earliestEntryDay(a, resolved.postedOn);
    const entryDate = askedDay ?? earliest;
    if (entryDate < earliest) throw badRequest('An asset is capitalised on or after the day its purchase was acquired and posted.', { reason: 'ERP_ASSET_ENTRY_TOO_EARLY', field: 'entryDate', earliest });
    await assertPeriodOpen(db, ctx, a.bookId, entryDate.slice(0, 7));
    return { entryDate, lines: mergePostingLines([debitLine(accounts.costAccount, a.costMinor), creditLine(resolved.account, a.costMinor)]) };
}

function assertWaiting(a: AssetRow, expectedVersion: number): void {
    if (a.assetStatus !== 'PENDING_APPROVAL') throw new ConflictError('The asset is not at this step.', { reason: 'ERP_ASSET_STATE', assetStatus: a.assetStatus });
    if (a.version !== expectedVersion) throw erpStaleVersion('fixed asset', assetView(a));
}

/**
 * Approve an asset. `entryDate` moves the journal to a later open month when
 * the purchase's own month is closed; the register holds the cost from then.
 */
export async function approveErpAsset(ctx: RequestContext, bookId: string, assetId: string, input: { expectedVersion: number; entryDate?: string }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'FixedAsset', assetId);
    const askedDay = input.entryDate === undefined ? null : cleanDay(input.entryDate, 'entryDate');
    const ready = await runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const a = await readAssetInTx(db, ctx, bookId, assetId);
        if (a.assetStatus === 'ACTIVE' && a.version === input.expectedVersion + 1 && a.approvedByUserId === ctx.userId) return { done: a };
        assertWaiting(a, input.expectedVersion);
        if ((await approvedAloneInTx(db, ctx, bookId, a.preparedByUserId)) === null) return { self: true as const };
        const journalId = await journalToFinishInTx(db, ctx.tenantId, bookId, assetEventIds.capitalisation(a.id));
        return { asset: a, journalId, plan: journalId ? null : await planCapitalisation(db, ctx, a, askedDay) };
    });
    if ('self' in ready) return refuseSelfApproval(ctx, 'FixedAsset', assetId);
    if ('done' in ready) return { ...assetView(ready.done as AssetRow), replayed: true };

    const { asset, plan } = ready;
    const journalId = ready.journalId ?? (plan === null ? null : await postAssetJournal(ctx, bookId, {
        eventId: assetEventIds.capitalisation(asset.id), documentType: 'FIXED_ASSET', sourceId: asset.id, effectType: 'CAPITALISE', entryDate: plan.entryDate,
        memo: `Fixed asset A-${asset.assetNumber}`, documentRef: `A-${asset.assetNumber}`,
    }, plan.lines, async (db) => {
        const again = await readAssetInTx(db, ctx, bookId, assetId);
        assertWaiting(again, input.expectedVersion);
        if ((await approvedAloneInTx(db, ctx, bookId, again.preparedByUserId)) === null) return refuseSelfApproval(ctx, 'FixedAsset', assetId);
        await planCapitalisation(db, ctx, again, askedDay);
    }));

    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, bookId);
        const a = await readAssetInTx(db, ctx, bookId, assetId);
        if (a.assetStatus === 'ACTIVE' && a.version === input.expectedVersion + 1 && a.approvedByUserId === ctx.userId) return { ...assetView(a), replayed: true };
        assertWaiting(a, input.expectedVersion);
        const approvedAlone = await approvedAloneInTx(db, ctx, bookId, a.preparedByUserId);
        if (approvedAlone === null) return refuseSelfApproval(ctx, 'FixedAsset', assetId);
        // Nothing was posted, so nothing held the source since it was read.
        if (journalId === null) await planCapitalisation(db, ctx, a, askedDay);
        else await journalToFinishInTx(db, ctx.tenantId, bookId, assetEventIds.capitalisation(a.id));
        const row = await moveAsset(db, ctx, a, { assetStatus: 'ACTIVE', approvedByUserId: ctx.userId, approvedAlone, approvedAt: now, capitalizationJournalId: journalId });
        await logEvent(db, ctx, {
            action: 'ERP_ASSET_APPROVED', entityType: 'FixedAsset', entityId: row.id,
            detailsJson: audit('erp_asset_approved', { bookId, assetNumber: row.assetNumber, journalId, approvedAlone, costMinor: String(row.costMinor), contentHash: row.contentHash, version: row.version }),
        });
        return { ...assetView(row), replayed: false };
    });
}
