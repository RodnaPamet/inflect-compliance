/**
 * Whether a book's assets, month closes and annual statements need a second
 * person (Inflect Business P18).
 *
 * They do until the workspace's owner says otherwise. With the setting off, the
 * person who prepared a record may approve it, and the record says so for good.
 * A change is a new row, so what was in force on any day can be read back.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { assertErp, assertErpPerson, isErpPerson, recordErpDenial } from '../policy';
import { lockTaxBook, readTaxBook } from '../tax-support';

const settingSelect = { id: true, revision: true, secondApprover: true, changedByUserId: true, createdAt: true } as const;

const isWorkspaceOwner = (ctx: RequestContext): boolean => ctx.role === 'OWNER' && ctx.appPermissions?.admin?.tenant_lifecycle === true;

/** Whether one person may do both steps in this book. A command reads it under the book's lock. */
export async function oneClosePersonAllowedInTx(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<boolean> {
    const newest = await db.erpCloseApproverSetting.findFirst({
        where: { tenantId: ctx.tenantId, bookId }, orderBy: { revision: 'desc' }, select: { secondApprover: true },
    });
    return newest?.secondApprover === false;
}

/**
 * What an approval by the caller is marked with: false when another person
 * prepared the record, true when the caller did and the book allows it, and
 * null when it needs a second person, which the command refuses.
 */
export async function approvedAloneInTx(db: PrismaTx, ctx: RequestContext, bookId: string, ...preparedBy: readonly (string | null)[]): Promise<boolean | null> {
    if (!preparedBy.includes(ctx.userId ?? null)) return false;
    return (await oneClosePersonAllowedInTx(db, ctx, bookId)) ? true : null;
}

export async function getErpCloseApproverSetting(ctx: RequestContext, input: { bookId: string }) {
    await assertErp(ctx, 'view', 'ErpCloseApproverSetting', input.bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const history = await db.erpCloseApproverSetting.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id }, orderBy: { revision: 'desc' }, take: 20, select: settingSelect,
        });
        return {
            bookId: book.id, secondApprover: history[0]?.secondApprover ?? true, revision: history[0]?.revision ?? 0, history,
            can: { change: isErpPerson(ctx) && isWorkspaceOwner(ctx) },
        };
    });
}

/** Turn the second person on or off for a book: the workspace's owner only. */
export async function setErpCloseApproverSetting(ctx: RequestContext, input: { bookId: string; secondApprover: boolean; expectedRevision: number }) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCloseApproverSetting', input.bookId);
    if (!isWorkspaceOwner(ctx)) {
        await recordErpDenial(ctx, 'ErpCloseApproverSetting', input.bookId, 'ERP_CLOSE_APPROVER_OWNER_ONLY');
        throw forbidden('Only the workspace owner decides whether a second person is needed.', { reason: 'ERP_CLOSE_APPROVER_OWNER_ONLY' });
    }
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const last = await db.erpCloseApproverSetting.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id }, orderBy: { revision: 'desc' }, select: settingSelect,
        });
        const revision = last?.revision ?? 0;
        const inForce = last?.secondApprover ?? true;
        if (inForce === input.secondApprover) return { bookId: book.id, secondApprover: inForce, revision, replayed: true };
        if (revision !== input.expectedRevision) {
            throw new ConflictError('Somebody changed this setting. Read it again.', { reason: 'ERP_STALE_VERSION', latest: { secondApprover: inForce, revision } });
        }
        const row = await db.erpCloseApproverSetting.create({
            data: { tenantId: ctx.tenantId, bookId: book.id, revision: revision + 1, secondApprover: input.secondApprover, changedByUserId: ctx.userId as string },
            select: settingSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_CLOSE_APPROVER_SETTING_CHANGED', entityType: 'ErpCloseApproverSetting', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_close_approver_setting_changed', bookId: book.id, revision: row.revision,
                before: { secondApprover: inForce }, after: { secondApprover: row.secondApprover },
            },
        });
        return { bookId: book.id, secondApprover: row.secondApprover, revision: row.revision, replayed: false };
    });
}
