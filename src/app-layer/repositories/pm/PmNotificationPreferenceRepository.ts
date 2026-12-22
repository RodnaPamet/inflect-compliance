/**
 * Members' notification choices (Islestone module A12e; Islestone's
 * `memberDeliveries` in `src/app-layer/notifications/settings.ts` and the reads
 * and writes of its `usecases/notification-preferences.ts`, same licensor).
 */
import type { EmailDelivery } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { PREFERENCE_TYPES, type PreferenceType } from '@/lib/modules/pm/notification-preferences';

export class PmNotificationPreferenceRepository {
    /** The stored rows of `userIds` for `types`: at most one per person and type, in one read. */
    static async listFor(db: PrismaTx, tenantId: string, userIds: readonly string[], types: readonly PreferenceType[] = PREFERENCE_TYPES) {
        if (userIds.length === 0 || types.length === 0) return [];
        return db.pmNotificationPreference.findMany({
            where: { tenantId, userId: { in: [...userIds] }, type: { in: [...types] } },
            take: userIds.length * types.length,
            select: { userId: true, type: true, inApp: true, emailDelivery: true },
        });
    }

    static async set(db: PrismaTx, ctx: RequestContext, type: PreferenceType, choice: { inApp: boolean; emailDelivery: EmailDelivery }) {
        await db.pmNotificationPreference.upsert({
            where: { tenantId_userId_type: { tenantId: ctx.tenantId, userId: ctx.userId, type } },
            create: { tenantId: ctx.tenantId, userId: ctx.userId, type, ...choice },
            update: choice,
        });
    }

    /** Back to the default: the row goes. */
    static async reset(db: PrismaTx, ctx: RequestContext, types: readonly PreferenceType[]) {
        if (types.length === 0) return;
        await db.pmNotificationPreference.deleteMany({ where: { tenantId: ctx.tenantId, userId: ctx.userId, type: { in: [...types] } } });
    }
}
