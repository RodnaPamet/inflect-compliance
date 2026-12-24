/**
 * Saying that a whole workspace is a rehearsal (Inflect Business P27.2).
 *
 * It is said before the workspace has any book and never taken back, so a real
 * book cannot become a rehearsal and a rehearsal cannot become the company.
 * From then on every number ERP gives here says TEST and nothing leaves
 * (`authority.ts`).
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { assertErp, assertErpPerson, holdsErpKey, isErpPerson, recordErpDenial } from '../policy';
import { lockErpRehearsalMarkInTx } from './authority';

const isWorkspaceOwner = (ctx: RequestContext): boolean => ctx.role === 'OWNER' && ctx.appPermissions?.admin?.tenant_lifecycle === true;

const hasBooks = async (db: PrismaTx, tenantId: string): Promise<boolean> => (await db.erpBook.findFirst({ where: { tenantId }, select: { id: true } })) !== null;

export async function readErpRehearsal(ctx: RequestContext) {
    await assertErp(ctx, 'view', 'ErpRehearsalWorkspace');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.erpRehearsalWorkspace.findFirst({ where: { tenantId: ctx.tenantId }, select: { createdAt: true, markedByUserId: true } });
        const mayMark = row === null && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve') && isWorkspaceOwner(ctx) && !(await hasBooks(db, ctx.tenantId));
        return { rehearsal: row !== null, markedAt: row?.createdAt ?? null, markedByUserId: row?.markedByUserId ?? null, can: { mark: mayMark } };
    });
}

/** Mark this workspace as a rehearsal: its owner, before the first book. Doing it again changes nothing. */
export async function markErpRehearsal(ctx: RequestContext): Promise<{ rehearsal: true; markedAt: Date; replayed: boolean }> {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpRehearsalWorkspace');
    if (!isWorkspaceOwner(ctx)) {
        await recordErpDenial(ctx, 'ErpRehearsalWorkspace', '-', 'ERP_REHEARSAL_OWNER_ONLY');
        throw forbidden('Only the workspace owner makes a workspace a rehearsal.', { reason: 'ERP_REHEARSAL_OWNER_ONLY' });
    }
    return runInTenantContext(ctx, async (db) => {
        // Two of the owner's clicks take turns, and so do a mark and the first book.
        await lockErpRehearsalMarkInTx(db, ctx.tenantId);
        const before = await db.erpRehearsalWorkspace.findFirst({ where: { tenantId: ctx.tenantId }, select: { createdAt: true } });
        if (before) return { rehearsal: true as const, markedAt: before.createdAt, replayed: true };
        if (await hasBooks(db, ctx.tenantId)) {
            throw new ConflictError('This workspace already has a book. A rehearsal needs a new workspace.', { reason: 'ERP_REHEARSAL_HAS_BOOKS' });
        }
        const row = await db.erpRehearsalWorkspace.create({ data: { tenantId: ctx.tenantId, markedByUserId: ctx.userId as string }, select: { id: true, createdAt: true } });
        await logEvent(db, ctx, {
            action: 'ERP_REHEARSAL_MARKED', entityType: 'ErpRehearsalWorkspace', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_rehearsal_marked' },
        });
        return { rehearsal: true as const, markedAt: row.createdAt, replayed: false };
    });
}
