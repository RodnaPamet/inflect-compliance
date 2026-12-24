/**
 * Whether a book's returns need a second person (Inflect Business P17).
 *
 * They do until the workspace's owner says otherwise. With the setting off,
 * the person who prepared a return may approve it and the person who recorded
 * a held document may decide it, and the record says so for good. A change is
 * a new row, so what was in force on any day can be read back.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { assertErp, assertErpPerson, isErpPerson, recordErpDenial } from './policy';
import { lockTaxBook, readTaxBook } from './tax-support';

const settingSelect = { id: true, revision: true, secondApprover: true, changedByUserId: true, createdAt: true } as const;

const isWorkspaceOwner = (ctx: RequestContext): boolean => ctx.role === 'OWNER' && ctx.appPermissions?.admin?.tenant_lifecycle === true;

/** Whether one person may do both steps in this book. Read under the book's lock. */
export async function onePersonAllowedInTx(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<boolean> {
    const newest = await db.erpTaxApproverSetting.findFirst({
        where: { tenantId: ctx.tenantId, bookId }, orderBy: { revision: 'desc' }, select: { secondApprover: true },
    });
    return newest?.secondApprover === false;
}

export async function getErpTaxApproverSetting(ctx: RequestContext, input: { bookId: string }) {
    await assertErp(ctx, 'view', 'ErpTaxApproverSetting', input.bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const history = await db.erpTaxApproverSetting.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id }, orderBy: { revision: 'desc' }, take: 20, select: settingSelect,
        });
        return {
            bookId: book.id, secondApprover: history[0]?.secondApprover ?? true, revision: history[0]?.revision ?? 0, history,
            can: { change: isErpPerson(ctx) && isWorkspaceOwner(ctx) },
        };
    });
}

/** Turn the second person on or off for a book: the workspace's owner only. */
export async function setErpTaxApproverSetting(
    ctx: RequestContext,
    input: { bookId: string; secondApprover: boolean; expectedRevision: number },
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpTaxApproverSetting', input.bookId);
    if (!isWorkspaceOwner(ctx)) {
        await recordErpDenial(ctx, 'ErpTaxApproverSetting', input.bookId, 'ERP_TAX_APPROVER_OWNER_ONLY');
        throw forbidden('Only the workspace owner decides whether a second person is needed.', { reason: 'ERP_TAX_APPROVER_OWNER_ONLY' });
    }
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const last = await db.erpTaxApproverSetting.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id }, orderBy: { revision: 'desc' }, select: settingSelect,
        });
        const revision = last?.revision ?? 0;
        const inForce = last?.secondApprover ?? true;
        if (inForce === input.secondApprover) return { bookId: book.id, secondApprover: inForce, revision, replayed: true };
        if (revision !== input.expectedRevision) {
            throw new ConflictError('Somebody changed this setting. Read it again.', { reason: 'ERP_STALE_VERSION', latest: { secondApprover: inForce, revision } });
        }
        const row = await db.erpTaxApproverSetting.create({
            data: { tenantId: ctx.tenantId, bookId: book.id, revision: revision + 1, secondApprover: input.secondApprover, changedByUserId: ctx.userId as string },
            select: settingSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_TAX_APPROVER_SETTING_CHANGED', entityType: 'ErpTaxApproverSetting', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_tax_approver_setting_changed', bookId: book.id, revision: row.revision,
                before: { secondApprover: inForce }, after: { secondApprover: row.secondApprover },
            },
        });
        return { bookId: book.id, secondApprover: row.secondApprover, revision: row.revision, replayed: false };
    });
}
