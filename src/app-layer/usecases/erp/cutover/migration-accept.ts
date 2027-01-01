/**
 * Accepting a migration pack (Inflect Business P27.1). A second person says
 * that what ERP holds is what was signed, and the pack is finished. ERP reads
 * its own records for it: a row that waits or is held, a kind nobody approved
 * or a single cent of difference refuses it, with the reading in the refusal.
 * Rows left out are no difference, but where the books still hold their value,
 * or a whole kind was left out, that person says that they saw it.
 */
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { readingAccepts, setAsideNeedsConfirming, type MigrationKind, type MigrationReadingPart } from '@/lib/erp/cutover/migration';
import { approvedAloneInTx } from '../close/approver';
import { assertErpPerson, erpFingerprint, erpStaleVersion, holdsErpKey, recordErpDenial } from '../policy';
import { asJson, lockTaxBook } from '../tax-support';
import { readReadingInTx } from './migration-reading';
import { refreshPackInTx } from './migration-refresh';
import { PACK_TX, packSelect, packStatusRefusal, readPack, type PackRow } from './migration-support';
import { packView } from './migration-view';

export const MIGRATION_READING_CONTRACT = 'inflect-erp-migration-reading/1';

/** Withdrawn packs of the book whose finished kinds still stand, newest first, brought up to what was decided. */
async function earlierPacksInTx(db: PrismaTx, ctx: RequestContext, pack: PackRow): Promise<PackRow[]> {
    const earlier = await db.erpMigrationPack.findMany({
        where: {
            tenantId: ctx.tenantId, bookId: pack.bookId, packStatus: 'WITHDRAWN', id: { not: pack.id }, manifestHash: { not: null },
            parts: { some: { partStatus: { not: 'WITHDRAWN' }, rowCount: { gt: 0 } } },
        },
        select: packSelect, orderBy: { packNo: 'desc' }, take: 100,
    });
    for (const p of earlier) await refreshPackInTx(db, ctx, p); // One pack at a time, and withdrawn ones are few.
    return earlier;
}

async function readingOf(db: PrismaTx, ctx: RequestContext, pack: PackRow): Promise<MigrationReadingPart[]> {
    await refreshPackInTx(db, ctx, pack);
    return readReadingInTx(db, ctx, pack, await earlierPacksInTx(db, ctx, pack));
}

/** The reading as it stands now, for whoever is about to accept, or to fix what differs. */
export async function readErpMigrationReading(ctx: RequestContext, packId: string) {
    await assertErpPerson(ctx, holdsErpKey(ctx, 'accounting_approve') ? 'accounting_approve' : 'accounting_manage', 'ErpMigrationPack', packId);
    const first = await runInTenantContext(ctx, (db) => readPack(db, ctx, packId));
    if (first.packStatus !== 'SIGNED') throw packStatusRefusal(first, 'SIGNED');
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, first.bookId);
        const pack = await readPack(db, ctx, packId);
        if (pack.packStatus !== 'SIGNED') throw packStatusRefusal(pack, 'SIGNED');
        const parts = await readingOf(db, ctx, pack);
        return { packId, version: pack.version, accepts: readingAccepts(parts), parts };
    }, PACK_TX);
}

/** What the person saw left out of a kind, by its number of rows, so that a row left out since is asked again. */
export interface SetAsideConfirmed { readonly rowKind: MigrationKind; readonly setAside: number }

export async function acceptErpMigrationPack(ctx: RequestContext, packId: string, input: { expectedVersion: number; confirmed?: readonly SetAsideConfirmed[] }) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpMigrationPack', packId);
    const first = await runInTenantContext(ctx, (db) => readPack(db, ctx, packId));
    const done = await runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, first.bookId);
        const pack = await readPack(db, ctx, packId);
        if (pack.packStatus === 'ACCEPTED' && pack.acceptedByUserId === ctx.userId && pack.version === input.expectedVersion + 1) return { view: await packView(db, ctx, pack), replayed: true };
        if (pack.packStatus !== 'SIGNED') throw packStatusRefusal(pack, 'SIGNED');
        if (pack.version !== input.expectedVersion) throw erpStaleVersion('migration pack', { id: pack.id, version: pack.version });
        const approvedAlone = await approvedAloneInTx(db, ctx, pack.bookId, pack.signedByUserId);
        if (approvedAlone === null) return { refused: 'SELF' as const };
        const parts = await readingOf(db, ctx, pack);
        const base = { category: 'custom' as const, bookId: pack.bookId, packNo: pack.packNo };
        if (!readingAccepts(parts)) {
            const differs = Object.fromEntries(parts.filter((p) => p.state === 'DIFFERS').map((p) => [p.rowKind, [...new Set(p.differences.map((d) => d.code))]]));
            await logEvent(db, ctx, { action: 'ERP_MIGRATION_ACCEPT_REFUSED', entityType: 'ErpMigrationPack', entityId: pack.id, detailsJson: { ...base, event: 'erp_migration_accept_refused', differs } });
            return { refused: 'DIFFERS' as const, parts };
        }
        const asked = parts.filter(setAsideNeedsConfirming).map((p) => ({ rowKind: p.rowKind, setAside: p.setAside }));
        const unconfirmed = asked.filter((a) => !input.confirmed?.some((c) => c.rowKind === a.rowKind && c.setAside === a.setAside));
        if (unconfirmed.length > 0) return { refused: 'UNCONFIRMED' as const, parts, unconfirmed };
        const reading = { contract: MIGRATION_READING_CONTRACT, bookId: pack.bookId, packNo: pack.packNo, manifestHash: pack.manifestHash, parts, confirmed: asked };
        const readingHash = erpFingerprint(reading);
        const moved = await db.erpMigrationPack.updateMany({
            where: { id: pack.id, tenantId: ctx.tenantId, packStatus: 'SIGNED', version: pack.version },
            data: { packStatus: 'ACCEPTED', readingJson: asJson(reading), readingHash, acceptedByUserId: ctx.userId, acceptedAt: new Date(), approvedAlone, version: pack.version + 1 },
        });
        if (moved.count !== 1) throw erpStaleVersion('migration pack', { id: pack.id, version: pack.version });
        await logEvent(db, ctx, {
            action: 'ERP_MIGRATION_PACK_ACCEPTED', entityType: 'ErpMigrationPack', entityId: pack.id,
            detailsJson: { ...base, event: 'erp_migration_pack_accepted', manifestHash: pack.manifestHash, readingHash, approvedAlone, confirmedKinds: asked.map((a) => a.rowKind) },
        });
        return { view: await packView(db, ctx, await readPack(db, ctx, packId)), replayed: false };
    }, PACK_TX);
    // What was decided meanwhile stays written down, so a refusal comes after the transaction.
    if ('view' in done && done.view) return { ...done.view, replayed: done.replayed };
    if (done.refused === 'SELF') {
        await recordErpDenial(ctx, 'ErpMigrationPack', packId, 'ERP_MIGRATION_SELF_APPROVAL');
        throw forbidden('Another person accepts the pack you signed.', { reason: 'ERP_MIGRATION_SELF_APPROVAL' });
    }
    if (done.refused === 'UNCONFIRMED') {
        throw new ConflictError('Rows were left out of this pack. Confirm what was left out before you accept it.', {
            reason: 'ERP_MIGRATION_SET_ASIDE_UNCONFIRMED', kinds: done.unconfirmed.map((u) => u.rowKind), reading: done.parts,
        });
    }
    throw new ConflictError('What ERP holds is not yet what was signed.', { reason: 'ERP_MIGRATION_DIFFERS', reading: done.parts });
}
