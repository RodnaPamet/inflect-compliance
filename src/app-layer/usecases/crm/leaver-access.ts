/**
 * A quote's customer links end with the membership of whoever made them
 * (Platform's `usecases/leaver-access.ts`, owner decision 2026-12-29).
 *
 * A link opens only while its creator is an active member who reads CRM, so a
 * leaver's open nothing already. They are revoked so that they do not open
 * again if the person comes back.
 */
import type { LeaverAccessHook } from '@/app-layer/usecases/leaver-access-types';
import { withModuleRowsVisible } from '@/lib/db/module-rows-visible';

export const crmLeaverAccessHook: LeaverAccessHook = {
    kinds: ['QUOTE_LINK'],
    read: (db, { tenantIds, makers }, now) =>
        withModuleRowsVisible(db, 'CRM', async () => {
            const rows = await db.crmQuoteDocumentLink.findMany({
                where: { tenantId: { in: tenantIds }, createdByUserId: makers, revokedAt: null, expiresAt: { gt: now } },
                select: { id: true, tenantId: true, createdByUserId: true, createdAt: true, lastOpenedAt: true },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            });
            // No name: the quote may be a colleague's private customer's.
            return rows.map((r) => ({ kind: 'QUOTE_LINK' as const, id: r.id, tenantId: r.tenantId, userId: r.createdByUserId, name: null, createdAt: r.createdAt, lastUsedAt: r.lastOpenedAt }));
        }),
    stop: (db, ctx, rows, now) =>
        withModuleRowsVisible(db, 'CRM', async () => {
            const revoked = await db.crmQuoteDocumentLink.updateManyAndReturn({
                where: { id: { in: rows.map((r) => r.id) }, tenantId: ctx.tenantId, revokedAt: null },
                data: { revokedAt: now, revokedByUserId: ctx.userId },
                select: { id: true },
            });
            return revoked.map((r) => r.id);
        }),
};
