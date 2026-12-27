/**
 * Whether a book's corporate tax and SAF-T filings need a second person
 * (Inflect Business P19).
 *
 * They do until the workspace's owner says otherwise. It is this phase's own
 * setting: switching it off here changes nothing for VAT returns or the
 * month close, which have theirs. A change is a new row, so what was in force
 * on any day can be read back.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { assertErp, assertErpPerson, isErpPerson, recordErpDenial } from '../policy';
import { lockTaxBook, readTaxBook } from '../tax-support';

const settingSelect = { id: true, revision: true, secondApprover: true, changedByUserId: true, createdAt: true } as const;

const isWorkspaceOwner = (ctx: RequestContext): boolean => ctx.role === 'OWNER' && ctx.appPermissions?.admin?.tenant_lifecycle === true;

export async function getErpFilingApproverSetting(ctx: RequestContext, input: { bookId: string }) {
    await assertErp(ctx, 'view', 'ErpFilingApproverSetting', input.bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const history = await db.erpFilingApproverSetting.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id }, orderBy: { revision: 'desc' }, take: 20, select: settingSelect,
        });
        return {
            bookId: book.id, secondApprover: history[0]?.secondApprover ?? true, revision: history[0]?.revision ?? 0, history,
            can: { change: isErpPerson(ctx) && isWorkspaceOwner(ctx) },
        };
    });
}

/** Turn the second person on or off for a book: the workspace's owner only. */
export async function setErpFilingApproverSetting(ctx: RequestContext, input: { bookId: string; secondApprover: boolean; expectedRevision: number }) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpFilingApproverSetting', input.bookId);
    if (!isWorkspaceOwner(ctx)) {
        await recordErpDenial(ctx, 'ErpFilingApproverSetting', input.bookId, 'ERP_FILING_APPROVER_OWNER_ONLY');
        throw forbidden('Only the workspace owner decides whether a second person is needed.', { reason: 'ERP_FILING_APPROVER_OWNER_ONLY' });
    }
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const last = await db.erpFilingApproverSetting.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id }, orderBy: { revision: 'desc' }, select: settingSelect,
        });
        const revision = last?.revision ?? 0;
        const inForce = last?.secondApprover ?? true;
        if (inForce === input.secondApprover) return { bookId: book.id, secondApprover: inForce, revision, replayed: true };
        if (revision !== input.expectedRevision) {
            throw new ConflictError('Somebody changed this setting. Read it again.', { reason: 'ERP_STALE_VERSION', latest: { secondApprover: inForce, revision } });
        }
        const row = await db.erpFilingApproverSetting.create({
            data: { tenantId: ctx.tenantId, bookId: book.id, revision: revision + 1, secondApprover: input.secondApprover, changedByUserId: ctx.userId as string },
            select: settingSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_FILING_APPROVER_SETTING_CHANGED', entityType: 'ErpFilingApproverSetting', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_filing_approver_setting_changed', bookId: book.id, revision: row.revision,
                before: { secondApprover: inForce }, after: { secondApprover: row.secondApprover },
            },
        });
        return { bookId: book.id, secondApprover: row.secondApprover, revision: row.revision, replayed: false };
    });
}
