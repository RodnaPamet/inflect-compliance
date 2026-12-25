/**
 * A person's own notifications in one workspace: read, marked read, streamed.
 *
 * They are the signed-in PERSON's. A context whose `userId` is a person's can
 * be an API key's (the key's creator) or an agent run's (the requester), and
 * neither is that person at their bell: a key given to an integration for one
 * kind of record would otherwise read what its creator is told about every
 * other. So all three refuse a key and an agent.
 */
import type { NextRequest } from 'next/server';
import { RequestContext } from '../types';
import { NotificationRepository } from '../repositories/NotificationRepository';
import { assertCanRead } from '../policies/common';
import { assertActingAsPerson } from '../policies/person-only.policies';
import { streamAuthority } from '../stream-authority';
import { runInTenantContext } from '@/lib/db-context';
import { notificationStreamResponse } from '@/lib/notifications/notification-sse';
import { editionAdmitsTenantPath, isEditionGatedTenantPath } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { explicitPolicyAdmitsTenantPath } from '@/lib/modules/policy';
import { readPolicyOf } from '@/lib/server/module-policy-surface.server';

const READING = 'Reading personal notifications';

export async function listMyNotifications(ctx: RequestContext) {
    assertCanRead(ctx); // Every user can read their own
    assertActingAsPerson(ctx, READING);
    const [rows, edition] = await Promise.all([
        runInTenantContext(ctx, (db) => NotificationRepository.listMine(db, ctx)),
        readTenantEdition({ tenantId: ctx.tenantId }),
    ]);
    // The workspace's product edition (Infleqt Audit 0c): a notification whose
    // link is a workspace page the edition does not list is not shown, since
    // following it would be refused. One with no link, or a link elsewhere,
    // stays.
    const linkOf = (row: { linkUrl?: string | null }) => {
        const link = typeof row.linkUrl === 'string' ? row.linkUrl.split(/[?#]/)[0] : null;
        return link && isEditionGatedTenantPath(link) ? link : null;
    };
    const admitted = rows.filter((row) => {
        const link = linkOf(row);
        return link === null || editionAdmitsTenantPath(edition, link);
    });
    // And the same for an EXPLICIT module workspace (Inflect Business P02.1b).
    // Its mode is read only when a row links to a page such a workspace could
    // not open.
    const beyondPolicy = (row: { linkUrl?: string | null }) => {
        const link = linkOf(row);
        return link !== null && !explicitPolicyAdmitsTenantPath(link);
    };
    if (!admitted.some(beyondPolicy) || (await readPolicyOf(ctx)) === 'LEGACY') return admitted;
    return admitted.filter((row) => !beyondPolicy(row));
}

export async function markNotificationRead(ctx: RequestContext, id: string) {
    assertCanRead(ctx); // Every user can write (mark read) their own
    assertActingAsPerson(ctx, 'Marking a personal notification read');
    return runInTenantContext(ctx, async (db) => {
        await NotificationRepository.markAsRead(db, ctx, id);
        return { success: true };
    });
}

/** The caller's bell as a live stream, for as long as they may read it. */
export async function streamMyNotifications(ctx: RequestContext, req: NextRequest): Promise<Response> {
    assertCanRead(ctx);
    assertActingAsPerson(ctx, READING);
    return notificationStreamResponse(ctx, req.signal, await streamAuthority(ctx, req));
}
