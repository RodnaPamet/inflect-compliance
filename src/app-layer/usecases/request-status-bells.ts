/**
 * AN AUDITOR'S OWN SWITCH FOR REQUEST STATUS BELLS (Infleqt Audit 3c, #6238;
 * owner decisions 69 and 70 in docs/infleqt-audit-roadmap.md).
 *
 * In an audit edition workspace, the bells an evidence request's status
 * changes ring for its auditors (submitted, recalled, colleagues added by the
 * client, an acceptance or a cancellation by another auditor) ring only for an
 * auditor who turned this on. It is off by default and each member's own:
 * nobody sets it for somebody else, and an API key sets nothing.
 *
 * Never held back: a bell to a Client (it is how a client learns of work), a
 * due-date reminder, and a comment's bell (a new discussion or a reply), which
 * no switch turns off. Inflect Compliance rings as before, whatever the column
 * holds.
 *
 * `setRequestStatusBells` is the column's only writer.
 */
import { runInTenantContext } from '@/lib/db-context';
import { forbidden, notFound } from '@/lib/errors/types';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { assertCanRead } from '../policies/common';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';

export interface RequestStatusBellsView {
    /** The switch exists in this workspace (an audit edition workspace). */
    available: boolean;
    on: boolean;
}

export async function getRequestStatusBells(ctx: RequestContext): Promise<RequestStatusBellsView> {
    assertCanRead(ctx);
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') return { available: false, on: false };
    return runInTenantContext(ctx, async (db) => {
        const row = await db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId: ctx.userId, status: 'ACTIVE' },
            select: { evidenceRequestStatusBells: true },
        });
        return { available: true, on: row?.evidenceRequestStatusBells ?? false };
    });
}

/** Turn the caller's own switch on or off. A person only, in an audit edition workspace. */
export async function setRequestStatusBells(ctx: RequestContext, on: boolean): Promise<RequestStatusBellsView> {
    assertCanRead(ctx);
    if (ctx.apiKeyId) {
        throw forbidden('An API key has no bell to switch.', { reason: 'REQUEST_STATUS_BELLS_PERSON_ONLY' });
    }
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw notFound('This setting is not part of this workspace.');
    }
    return runInTenantContext(ctx, async (db) => {
        const membership = await db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId: ctx.userId, status: 'ACTIVE' },
            select: { id: true },
        });
        if (!membership) throw notFound('Membership not found');
        await db.tenantMembership.update({
            where: { id: membership.id },
            data: { evidenceRequestStatusBells: on },
        });
        await logEvent(db, ctx, {
            action: 'REQUEST_STATUS_BELLS_CHANGED',
            entityType: 'TenantMembership',
            entityId: membership.id,
            details: `Request status bells turned ${on ? 'on' : 'off'}`,
            detailsJson: { category: 'custom', event: 'request_status_bells_changed', after: { evidenceRequestStatusBells: on } },
        });
        return { available: true, on };
    });
}
