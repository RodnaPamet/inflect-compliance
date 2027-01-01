/**
 * What a second person has decided since a pack was loaded (Inflect Business
 * P27.1). The opening journal, each asset, each warehouse and each stock cost is
 * approved in its own place, by ERP's own rules; this reads those decisions back
 * and moves the pack's rows and kinds on. It decides nothing itself.
 */
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { MIGRATION_ROWS_MAX, isOpeningKind } from '@/lib/erp/cutover/migration';
import { assertErpPerson, holdsErpKey } from '../policy';
import { lockTaxBook } from '../tax-support';
import { refreshStockInTx } from './migration-kinds/stock';
import { PACK_TX, movePart, readPack, readParts, readPostedOpening, settlePartInTx, type PackRow, type PartRow } from './migration-support';
import { packView } from './migration-view';

async function approve(db: PrismaTx, ctx: RequestContext, pack: PackRow, part: PartRow, by: string, at: Date): Promise<PartRow> {
    const moved = await movePart(db, ctx, part, { partStatus: 'APPROVED', approvedByUserId: by, approvedAt: at });
    await logEvent(db, ctx, {
        action: 'ERP_MIGRATION_PART_APPROVED', entityType: 'ErpMigrationPack', entityId: pack.id,
        detailsJson: { category: 'custom', event: 'erp_migration_part_approved', bookId: pack.bookId, packNo: pack.packNo, rowKind: part.rowKind, approvedByUserId: by },
    });
    return moved;
}

/** The opening parts stand once their journal is posted, and by whom. */
async function refreshOpening(db: PrismaTx, ctx: RequestContext, pack: PackRow, part: PartRow): Promise<void> {
    if (!part.targetId) return;
    const posted = await readPostedOpening(db, ctx, pack.bookId);
    const by = posted?.approvedByUserId ?? posted?.postedByUserId;
    if (!posted || posted.id !== part.targetId || !by || !posted.postedAt) return;
    await db.erpMigrationRow.updateMany({
        where: { tenantId: ctx.tenantId, partId: part.id, rowStatus: { in: ['WAITING', 'HELD'] } },
        data: { rowStatus: 'LOADED', outcomeCode: null, targetType: 'ErpJournal', targetId: posted.id, version: { increment: 1 } },
    });
    await approve(db, ctx, pack, await settlePartInTx(db, ctx, part, { by: posted.draftedByUserId }), by, posted.postedAt);
}

/** The assets stand once somebody approved every one of them. */
async function refreshAssets(db: PrismaTx, ctx: RequestContext, pack: PackRow, part: PartRow): Promise<void> {
    if (part.partStatus !== 'LOADED') return;
    const rows = await db.erpMigrationRow.findMany({ where: { tenantId: ctx.tenantId, partId: part.id, rowStatus: 'LOADED' }, select: { targetId: true }, take: MIGRATION_ROWS_MAX });
    if (rows.length === 0) return;
    const ids = rows.flatMap((r) => (r.targetId ? [r.targetId] : []));
    const approved = await db.fixedAsset.findMany({
        where: { tenantId: ctx.tenantId, id: { in: ids }, assetStatus: { in: ['ACTIVE', 'DISPOSED'] }, approvedByUserId: { not: null }, approvedAt: { not: null } },
        select: { approvedByUserId: true, approvedAt: true }, orderBy: { approvedAt: 'desc' }, take: MIGRATION_ROWS_MAX,
    });
    const last = approved[0];
    if (approved.length !== rows.length || !last?.approvedByUserId || !last.approvedAt) return;
    await approve(db, ctx, pack, part, last.approvedByUserId, last.approvedAt);
}

/** Bring the kinds of one pack that still wait up to what was decided. The caller holds the book's lock. */
export async function refreshPackInTx(db: PrismaTx, ctx: RequestContext, pack: PackRow): Promise<void> {
    if (pack.packStatus !== 'SIGNED' && pack.packStatus !== 'WITHDRAWN') return;
    for (const part of await readParts(db, ctx, pack.id)) {
        // A stock kind may be decided before a load of it was recorded, so STAGED counts too.
        if (part.partStatus === 'APPROVED' || part.partStatus === 'WITHDRAWN' || part.rowCount === 0) continue;
        if (isOpeningKind(part.rowKind)) await refreshOpening(db, ctx, pack, part);
        else if (part.rowKind === 'ASSETS') await refreshAssets(db, ctx, pack, part);
        else if (part.rowKind === 'STOCK_LAYERS') {
            const { part: now, approver } = await refreshStockInTx(db, ctx, pack, part, (p) => settlePartInTx(db, ctx, p));
            if (approver) await approve(db, ctx, pack, now, approver.by, approver.at);
        }
    }
}

/** The same in a transaction of its own, for a command that goes on from there. */
export const refreshPack = (ctx: RequestContext, packId: string): Promise<void> => runInTenantContext(ctx, async (db) => {
    const first = await readPack(db, ctx, packId);
    await lockTaxBook(db, first.bookId);
    await refreshPackInTx(db, ctx, await readPack(db, ctx, packId));
}, PACK_TX);

/** Read the decisions back now, for somebody looking at the pack. */
export async function refreshErpMigrationPack(ctx: RequestContext, packId: string) {
    await assertErpPerson(ctx, holdsErpKey(ctx, 'accounting_approve') ? 'accounting_approve' : 'accounting_manage', 'ErpMigrationPack', packId);
    await refreshPack(ctx, packId);
    return runInTenantContext(ctx, async (db) => packView(db, ctx, await readPack(db, ctx, packId)), PACK_TX);
}
