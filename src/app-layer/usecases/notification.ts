import { RequestContext } from '../types';
import { NotificationRepository } from '../repositories/NotificationRepository';
import { assertCanRead } from '../policies/common';
import { runInTenantContext } from '@/lib/db-context';
import { editionAdmitsTenantPath, isEditionGatedTenantPath } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';

export async function listMyNotifications(ctx: RequestContext) {
    assertCanRead(ctx); // Every user can read their own
    const [rows, edition] = await Promise.all([
        runInTenantContext(ctx, (db) => NotificationRepository.listMine(db, ctx)),
        readTenantEdition({ tenantId: ctx.tenantId }),
    ]);
    // The workspace's product edition (Infleqt Audit 0c): a notification whose
    // link is a workspace page the edition does not list is not shown, since
    // following it would be refused. One with no link, or a link elsewhere,
    // stays.
    return rows.filter((row) => {
        const link = typeof row.linkUrl === 'string' ? row.linkUrl.split(/[?#]/)[0] : null;
        if (!link || !isEditionGatedTenantPath(link)) return true;
        return editionAdmitsTenantPath(edition, link);
    });
}

export async function markNotificationRead(ctx: RequestContext, id: string) {
    assertCanRead(ctx); // Every user can write (mark read) their own
    return runInTenantContext(ctx, async (db) => {
        await NotificationRepository.markAsRead(db, ctx, id);
        return { success: true };
    });
}
