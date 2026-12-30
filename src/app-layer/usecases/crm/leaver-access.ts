/**
 * A quote's customer links end with the membership of whoever made them
 * (Platform's `usecases/leaver-access.ts`, owner decision 2026-12-29).
 *
 * A link opens only while its creator is an active member who reads CRM, so a
 * leaver's open nothing already. They are revoked so that they do not open
 * again if the person comes back.
 */
import type { Prisma } from '@prisma/client';

import type { LeaverAccessSource, LeaverScope } from '@/app-layer/usecases/leaver-access-types';
import { withModuleRowsVisible } from '@/lib/db/module-rows-visible';

const linksOf = ({ tenantIds, makers }: LeaverScope, now: Date) =>
    ({ tenantId: { in: tenantIds }, createdByUserId: makers, revokedAt: null, expiresAt: { gt: now } }) satisfies Prisma.CrmQuoteDocumentLinkWhereInput;

const QUOTE_LINK: LeaverAccessSource = {
    count: (db, scope, now) =>
        withModuleRowsVisible(db, 'CRM', async () =>
            (await db.crmQuoteDocumentLink.groupBy({ by: ['tenantId', 'createdByUserId'], where: linksOf(scope, now), _count: true })).map((r) => ({
                tenantId: r.tenantId, userId: r.createdByUserId, count: r._count,
            }))),
    read: (db, scope, now, take) =>
        withModuleRowsVisible(db, 'CRM', async () =>
            (await db.crmQuoteDocumentLink.findMany({
                where: linksOf(scope, now),
                select: { id: true, tenantId: true, createdByUserId: true, createdAt: true, lastOpenedAt: true },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take,
                // No name: the quote may be a colleague's private customer's.
            })).map((r) => ({ id: r.id, tenantId: r.tenantId, userId: r.createdByUserId, name: null, createdAt: r.createdAt, lastUsedAt: r.lastOpenedAt }))),
    stop: (db, { tenantId, userId }, makers, now) =>
        withModuleRowsVisible(db, 'CRM', async () =>
            (await db.crmQuoteDocumentLink.updateManyAndReturn({
                where: linksOf({ tenantIds: [tenantId], makers: { in: makers } }, now),
                data: { revokedAt: now, revokedByUserId: userId },
                select: { id: true, createdByUserId: true },
            })).map((r) => ({ id: r.id, userId: r.createdByUserId }))),
};

export const crmLeaverAccess = { QUOTE_LINK };
