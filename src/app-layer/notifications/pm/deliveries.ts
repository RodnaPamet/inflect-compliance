/**
 * What each person gets for each type of the PM module's notifications: the
 * bell, and the email channel, after the workspace's ceiling (Islestone module
 * A12e; Islestone's `memberDeliveries` and `isInAppTypeEnabled`, same licensor;
 * its owner decision 132). The one seam the bell writer, the immediate emails
 * and the digest ask before they write.
 *
 * TWO reads for the whole batch, whatever the number of people and types: the
 * workspace's settings row and the people's choices. It fails open: no
 * settings row means the workspace muted nothing, and no choice means the
 * type's default. A notification that goes silent because a row is missing is
 * the failure nobody notices.
 */
import type { PrismaTx } from '@/lib/db-context';
import { PmNotificationPreferenceRepository } from '@/app-layer/repositories/pm/PmNotificationPreferenceRepository';
import { resolveDelivery, type PreferenceCeiling, type PreferenceType, type ResolvedDelivery } from '@/lib/modules/pm/notification-preferences';

/** One person's delivery of one type. */
export type DeliveryOf = (userId: string, type: PreferenceType) => ResolvedDelivery;

export async function readPreferenceCeiling(db: PrismaTx, tenantId: string): Promise<PreferenceCeiling> {
    const settings = await db.tenantNotificationSettings.findUnique({ where: { tenantId }, select: { enabled: true, mutedInAppTypes: true } });
    // The mute list is NULL on a row an older container wrote: nothing muted.
    return { emailEnabled: settings?.enabled ?? true, mutedInAppTypes: settings?.mutedInAppTypes ?? [] };
}

export async function readDeliveries(db: PrismaTx, tenantId: string, userIds: readonly string[], types: readonly PreferenceType[]): Promise<DeliveryOf> {
    const [ceiling, rows] = [await readPreferenceCeiling(db, tenantId), await PmNotificationPreferenceRepository.listFor(db, tenantId, [...new Set(userIds)], [...new Set(types)])];
    const stored = new Map(rows.map((r) => [`${r.userId}:${r.type}`, r]));
    return (userId, type) => resolveDelivery(type, stored.get(`${userId}:${type}`) ?? null, ceiling);
}
