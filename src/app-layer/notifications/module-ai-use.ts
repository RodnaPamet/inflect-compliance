/**
 * Tell the people who look after a module that most of the AI its plan includes for
 * the month is used (Islestone module 8.1c). The module says who they are; this writes
 * one bell to each, once a month, and nothing else.
 *
 * The type is `GENERAL`, as that of the other notices about a plan
 * (`./module-lifecycle.ts`): a new `NotificationType` value would need two deploys. The
 * row names no module for the same reason as theirs: it is about what was bought.
 */
import type { GrantedModule } from '@prisma/client';

import { publishNotificationEvent } from '@/lib/notifications/notification-bus';
import { stockNotificationText, stockNotificationTitle } from '@/lib/notifications/stock-notifications';
import { prisma } from '@/lib/prisma';

import { insertedNotificationIds } from './inserted-ids';

export interface ModuleAiNearLimit {
    readonly tenantId: string;
    /** Whom to tell, as the module decided. */
    readonly userIds: readonly string[];
    readonly module: GrantedModule;
    /** What people know the module by. */
    readonly moduleName: string;
    /** When the month's amount is whole again: the start of the next month, which also names this one. */
    readonly renewsAt: Date;
    readonly linkUrl: string | null;
}

/** Answers how many were told now; whoever was told this month already is not told again. */
export async function notifyModuleAiNearLimit({ tenantId, userIds, module, moduleName, renewsAt, linkUrl }: ModuleAiNearLimit): Promise<number> {
    const date = renewsAt.toISOString().slice(0, 10);
    const params = { module: moduleName, date };
    const words = { title: stockNotificationTitle('MODULE_AI_NEAR_LIMIT', params), message: stockNotificationText('MODULE_AI_NEAR_LIMIT', params), linkUrl };
    const all = userIds.map((userId) => ({ tenantId, userId, type: 'GENERAL' as const, ...words, dedupeKey: `MODULE_AI_NEAR_LIMIT:${tenantId}:${module}:${date}:${userId}` }));
    // Every run and question after the first asks again, so those told already are left out before the write.
    const told = await insertedNotificationIds(prisma, tenantId, all.map((r) => r.dedupeKey));
    const rows = all.filter((r) => !told.has(r.dedupeKey));
    if (rows.length === 0) return 0;
    const { count } = await prisma.notification.createMany({ data: rows, skipDuplicates: true });
    if (count === 0) return 0;
    const inserted = await insertedNotificationIds(prisma, tenantId, rows.map((r) => r.dedupeKey));
    for (const { userId, dedupeKey } of rows) {
        const row = inserted.get(dedupeKey);
        if (row) publishNotificationEvent(tenantId, userId, { id: row.id, type: 'GENERAL', ...words, read: false, createdAt: row.createdAt.toISOString() });
    }
    return count;
}
