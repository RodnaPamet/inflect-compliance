/**
 * What a workspace's identity provider did that nobody here saw it do: it
 * switched off an AI admin, and the Owners are told (owner decision,
 * 2026-10-25); or it ended a membership and keys and links stopped with it
 * (`notifyAdminsOfScimStoppedAccess`, below).
 *
 * A SCIM deprovision deactivates an AI_ADMIN membership as it does an
 * EDITOR's (`isScimStatusProtectedRole`, owner decision of 2026-10-18): a
 * Groups push can grant the role, so the directory must be able to take it
 * away, or a leaver keeps the agent keys until somebody notices. That rule
 * stands. What it lacked was the noticing — on the members page only an
 * Owner deactivates an AI admin (#4118), so the directory doing it is the one
 * path an Owner would not otherwise learn of from their own act.
 *
 * One bell notification per ACTIVE Owner, bounded as the agentic fallback is.
 * The type is `GENERAL`: a new `NotificationType` value would need two
 * deploys, because a container whose Prisma client predates it fails every
 * read of a row carrying it — the bell list among them. The dedupe key carries
 * the deactivation's own timestamp, so a SCIM retry of the same deprovision
 * tells nobody twice and a later deprovision of the same person tells them
 * again.
 */
import type { PrismaClient, Role } from '@prisma/client';
import { publishNotificationEvent } from '@/lib/notifications/notification-bus';
import { insertedNotificationIds } from './inserted-ids';
import { tenantPageLink } from './tenant-link';
import { SOMEBODY, stockNotificationText, stockNotificationTitle } from '@/lib/notifications/stock-notifications';

/** Same bound as `resolveAgenticRecipients`: a broadcast must not become a mail bomb. */
const MAX_RECIPIENTS = 50;

/** A stock sentence the bell words in the reader's language (#5929). */
export const SCIM_AI_ADMIN_DEPROVISIONED_TITLE = stockNotificationTitle('SCIM_AI_ADMIN_DEACTIVATED');

export interface ScimAiAdminDeprovision {
    tenantId: string;
    /** The deactivated person. */
    userId: string;
    membershipId: string;
    /** The `deactivatedAt` the SCIM write stamped. */
    deactivatedAt: Date;
}

type Db = Pick<PrismaClient, 'tenantMembership' | 'user' | 'tenant' | 'notification'>;

const whoIs = async (db: Db, userId: string): Promise<string> => {
    const person = await db.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
    return person?.name || person?.email || SOMEBODY;
};

/** One bell for each ACTIVE member in these roles, once per `key`. */
async function ringEach(
    db: Db,
    input: { tenantId: string; roles: Role[]; title: string; message: string; path: string; key: string; at: Date },
): Promise<{ created: number }> {
    const { tenantId, title, message, key } = input;
    const people = await db.tenantMembership.findMany({
        where: { tenantId, role: { in: input.roles }, status: 'ACTIVE' },
        select: { userId: true },
        orderBy: { createdAt: 'asc' },
        take: MAX_RECIPIENTS,
    });
    if (people.length === 0) return { created: 0 };
    // A SCIM context carries no slug, so it is looked up, as
    // `resolveTenantSlugForLinks` does for a context without one.
    const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { slug: true } });
    const linkUrl = tenantPageLink(tenant?.slug, input.path);

    const keyFor = (userId: string) => `${key}:${userId}`;
    const res = await db.notification.createMany({
        data: people.map((o) => ({ tenantId, userId: o.userId, type: 'GENERAL' as const, title, message, linkUrl, dedupeKey: keyFor(o.userId) })),
        skipDuplicates: true,
    });

    // Published only on a real write, as `createAgenticNotification` does: an
    // SSE event for a row the dedupe key rejected would show a notification
    // that is not in the list the bell opens. Each event carries the ROW's id,
    // read back by the unique dedupe key (#5305), so marking it read works.
    if (res.count > 0) {
        const inserted = await insertedNotificationIds(db, tenantId, people.map((o) => keyFor(o.userId)));
        for (const o of people) {
            const written = inserted.get(keyFor(o.userId));
            if (!written) continue;
            publishNotificationEvent(tenantId, o.userId, {
                id: written.id, type: 'GENERAL', title, message, read: false, linkUrl, createdAt: input.at.toISOString(),
            });
        }
    }
    return { created: res.count };
}

export async function notifyOwnersOfScimAiAdminDeprovision(db: Db, input: ScimAiAdminDeprovision): Promise<{ created: number }> {
    return ringEach(db, {
        tenantId: input.tenantId,
        roles: ['OWNER'],
        title: SCIM_AI_ADMIN_DEPROVISIONED_TITLE,
        message: stockNotificationText('SCIM_AI_ADMIN_DEACTIVATED', { who: await whoIs(db, input.userId) }),
        path: '/admin/members',
        key: `SCIM_AI_ADMIN_DEPROVISIONED:${input.membershipId}:${input.deactivatedAt.toISOString()}`,
        at: input.deactivatedAt,
    });
}

/**
 * Tell the Owners and Admins that the directory ended a membership, and that
 * keys and links the person had made stopped with it, for good (owner decision
 * 2026-12-29). Every other act that ends a membership says so in its dialog
 * first; a directory asks nobody. Only when something stopped.
 *
 * It opens the API keys page when a key stopped, which names each one with who
 * made it: a key is what another system still sends. Otherwise the audit log,
 * whose entry says how many of what.
 */
export async function notifyAdminsOfScimStoppedAccess(
    db: Db,
    input: { tenantId: string; userId: string; membershipId: string; at: Date; stopped: ReadonlyArray<{ kind: string; ids: readonly string[] }> },
): Promise<{ created: number }> {
    return ringEach(db, {
        tenantId: input.tenantId,
        roles: ['OWNER', 'ADMIN'],
        title: stockNotificationTitle('SCIM_KEYS_AND_LINKS_STOPPED'),
        message: stockNotificationText('SCIM_KEYS_AND_LINKS_STOPPED', {
            who: await whoIs(db, input.userId),
            number: input.stopped.reduce((sum, s) => sum + s.ids.length, 0),
        }),
        path: input.stopped.some((s) => s.kind === 'API_KEY') ? '/admin/api-keys' : '/admin/audit-log',
        key: `SCIM_KEYS_AND_LINKS_STOPPED:${input.membershipId}:${input.at.toISOString()}`,
        at: input.at,
    });
}
