/**
 * Tell a workspace's owners and admins that an AI skill of a module was paused there
 * because people refused most of what it proposed (Islestone module, H7).
 *
 * One bell for each person and pause, written with the pause itself, so nobody is told of
 * one that did not come about, and announced after it is committed. The type is `GENERAL`,
 * as that of the other notices about a module (`./module-lifecycle.ts`): a new
 * `NotificationType` value would need two deploys. The bell says which module; which skill
 * it was, and what was counted, stands on the page it opens.
 */
import type { GrantedModule } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { publishNotificationEvent } from '@/lib/notifications/notification-bus';
import { stockNotificationText, stockNotificationTitle } from '@/lib/notifications/stock-notifications';

import { MAX_RECIPIENTS_PER_WORKSPACE } from './module-lifecycle';
import { resolveTenantSlugForLinks, tenantPageLink } from './tenant-link';

/** What people know a module by. */
const MODULE_NAMES: Readonly<Record<GrantedModule, string>> = { CRM: 'CRM', ERP: 'ERP', PM: 'Islestone' };

export interface WrittenBell {
    readonly id: string;
    readonly userId: string;
    readonly title: string;
    readonly message: string;
    readonly linkUrl: string | null;
    readonly createdAt: Date;
}

/** Inside the transaction that pauses. */
export async function writeModuleSkillPaused(db: PrismaTx, tenantId: string, pauses: readonly { readonly id: string; readonly module: GrantedModule }[]): Promise<WrittenBell[]> {
    const people = await db.tenantMembership.findMany({
        where: { tenantId, role: { in: ['OWNER', 'ADMIN'] }, status: 'ACTIVE' },
        select: { userId: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: MAX_RECIPIENTS_PER_WORKSPACE,
    });
    if (people.length === 0) return [];
    const linkUrl = tenantPageLink(await resolveTenantSlugForLinks(db, { tenantId }), '/admin/ai-features');
    return db.notification.createManyAndReturn({
        data: pauses.flatMap((pause) => {
            const params = { module: MODULE_NAMES[pause.module] };
            const words = { title: stockNotificationTitle('MODULE_SKILL_PAUSED', params), message: stockNotificationText('MODULE_SKILL_PAUSED', params), linkUrl };
            return people.map(({ userId }) => ({ tenantId, userId, type: 'GENERAL' as const, ...words, dedupeKey: `MODULE_SKILL_PAUSED:${pause.id}:${userId}` }));
        }),
        select: { id: true, userId: true, title: true, message: true, linkUrl: true, createdAt: true },
    });
}

/** After it is committed. */
export function announceModuleSkillPaused(tenantId: string, bells: readonly WrittenBell[]): void {
    for (const { userId, createdAt, ...bell } of bells) {
        publishNotificationEvent(tenantId, userId, { ...bell, type: 'GENERAL', read: false, createdAt: createdAt.toISOString() });
    }
}
