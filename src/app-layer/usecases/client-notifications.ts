/**
 * A client user's bell (Infleqt Audit 3e, #6240).
 *
 * A Client reaches only its own namespace, so it reads its notifications
 * there: `GET /api/t/:slug/client/notifications` and, to mark one read,
 * `POST …/client/notifications/:id/read`. Both sit behind `getClientCtx`.
 *
 * Only notifications whose link is inside the client namespace are listed: a
 * bell written before 3e, or one somebody else's writer pointed at a firm
 * page, would be a link the Client is refused. Every evidence-request and
 * comment bell to a Client links there since 3e (`notifications/client-links`).
 *
 * The person is the session's own, never a parameter: a Client reads and
 * marks its own rows and nobody else's (`NotificationRepository` filters by
 * `ctx.userId`).
 */
import { runInTenantContext } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { NotificationRepository } from '../repositories/NotificationRepository';
import { isClientNamespaceLink } from '../notifications/client-links';
import type { RequestContext } from '../types';

export interface ClientNotificationRow {
    id: string;
    type: string;
    title: string;
    message: string;
    read: boolean;
    linkUrl: string | null;
    createdAt: string;
}

function assertClient(ctx: RequestContext): asserts ctx is RequestContext & { tenantSlug: string } {
    // No Client authority reads nothing, as the rest of the namespace does.
    if (!ctx.client || !ctx.tenantSlug) throw notFound('Notifications not found');
}

/** The Client's own recent notifications that lead somewhere it can go. */
export async function listClientNotifications(ctx: RequestContext): Promise<ClientNotificationRow[]> {
    assertClient(ctx);
    const slug = ctx.tenantSlug;
    const rows = await runInTenantContext(ctx, (db) => NotificationRepository.listMine(db, ctx));
    return rows
        .filter((row) => isClientNamespaceLink(slug, row.linkUrl))
        .map((row) => ({
            id: row.id,
            type: row.type,
            title: row.title,
            message: row.message,
            read: row.read,
            linkUrl: row.linkUrl,
            createdAt: row.createdAt.toISOString(),
        }));
}

/** Mark one of the Client's own notifications read. Somebody else's is a no-op. */
export async function markClientNotificationRead(ctx: RequestContext, id: string): Promise<{ success: true }> {
    assertClient(ctx);
    await runInTenantContext(ctx, (db) => NotificationRepository.markAsRead(db, ctx, id));
    return { success: true };
}
