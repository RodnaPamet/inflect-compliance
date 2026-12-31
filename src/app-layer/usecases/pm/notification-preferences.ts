/**
 * A member's own notification preferences in the PM module (Islestone module
 * A12e; Islestone's `usecases/notification-preferences.ts`, same licensor; its
 * owner decision 132): read with the defaults filled and the workspace's
 * ceiling applied, and changed. The key is `pm.view`, which every role in the module
 * holds, a guest's listed request too (8.4g): each manages their own, and every row is
 * keyed by the caller's own user id. A guest is shown what a guest is told, and no
 * daily digest. Only the signed-in person changes them (403
 * `NOT_A_PERSON` for an API key or an agent).
 */
import { logEvent } from '@/app-layer/events/audit';
import { readPreferenceCeiling } from '@/app-layer/notifications/pm/deliveries';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { PmNotificationPreferenceRepository } from '@/app-layer/repositories/pm/PmNotificationPreferenceRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import type { EmailDelivery } from '@prisma/client';
import { env } from '@/env';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, forbidden } from '@/lib/errors/types';
import { GUEST_PREFERENCE_TYPES, PREFERENCE_TYPES, choiceRefusal, emailChoicesFor, resolveDelivery, switchOfType, type PreferenceChoice, type PreferenceType, type PreferencesData } from '@/lib/modules/pm/notification-preferences';
import { runInPmContext } from '@/lib/pm/db-context';

import { assertPm } from './policy';

/** One type to change: a choice, or back to the type's default. */
export type PreferenceChange = ({ type: PreferenceType } & PreferenceChoice) | { type: PreferenceType; reset: true };

/** Whether this deployment writes the type at all (7.4c), and to a person like the caller (8.4g): one that is not is neither shown nor chosen about, so no row names it. */
function isSent(ctx: RequestContext, type: PreferenceType): boolean {
    const waitsOn = switchOfType(type);
    return (waitsOn === null || env[waitsOn] === '1') && (!ctx.projectGuest || GUEST_PREFERENCE_TYPES.has(type));
}

async function read(db: PrismaTx, ctx: RequestContext): Promise<PreferencesData> {
    const ceiling = await readPreferenceCeiling(db, ctx.tenantId);
    const stored = new Map((await PmNotificationPreferenceRepository.listFor(db, ctx.tenantId, [ctx.userId])).map((r) => [r.type as PreferenceType, r]));
    return {
        rows: PREFERENCE_TYPES.filter((type) => isSent(ctx, type)).map((type) => {
            const r = resolveDelivery(type, stored.get(type) ?? null, ceiling);
            // A guest gets no digest, so "daily" is said as what it comes to: no email.
            const said = (email: EmailDelivery) => (ctx.projectGuest && email === 'DAILY' ? 'OFF' : email);
            return {
                type,
                inApp: r.chosen.inApp,
                email: said(r.chosen.email),
                isDefault: r.isDefault,
                effectiveInApp: r.inApp,
                effectiveEmail: said(r.email),
                inAppCap: r.inAppCap,
                emailCap: said(r.chosen.email) === 'OFF' ? null : r.emailCap,
                emailChoices: emailChoicesFor(type).filter((email) => said(email) === email),
            };
        }),
    };
}

export async function getMyPmNotificationPreferences(ctx: RequestContext): Promise<PreferencesData> {
    await assertPm(ctx, ['pm', 'view'], 'PmNotificationPreference');
    return runInPmContext(ctx, (db) => read(db, ctx));
}

/** Change some types, in one transaction; audited with each changed type, before and after. */
export async function updateMyPmNotificationPreferences(ctx: RequestContext, changes: readonly PreferenceChange[]): Promise<PreferencesData> {
    await assertPm(ctx, ['pm', 'view'], 'PmNotificationPreference');
    if (!isPersonContext(ctx)) throw forbidden('Notification preferences are changed by the person themselves, not by an API key or an agent.', { reason: 'NOT_A_PERSON' });
    if (new Set(changes.map((c) => c.type)).size !== changes.length) throw badRequest('Name each kind of notification once.', { reason: 'DUPLICATE_TYPE' });
    for (const change of changes) {
        if (!isSent(ctx, change.type)) throw badRequest('This kind of notification is not sent here.', { reason: 'TYPE_NOT_SENT', type: change.type });
        if (ctx.projectGuest && 'email' in change && change.email === 'DAILY') throw badRequest('A guest gets no daily digest.', { reason: 'DAILY_NOT_OFFERED', type: change.type });
        const refusal = 'reset' in change ? null : choiceRefusal(change.type, change);
        if (refusal === 'EMAIL_NOT_OFFERED') throw badRequest('This kind of notification is not emailed.', { reason: refusal, type: change.type });
        if (refusal === 'IMMEDIATE_NOT_OFFERED') throw badRequest('This kind of notification is not emailed at once.', { reason: refusal, type: change.type });
        if (refusal === 'DAILY_NOT_OFFERED') throw badRequest('This kind of notification is emailed at once or not at all, because its email carries a file.', { reason: refusal, type: change.type });
        if (refusal === 'DAILY_NEEDS_IN_APP') throw badRequest('The daily digest lists this kind from your notifications, so it needs them on.', { reason: refusal, type: change.type });
    }
    return runInPmContext(ctx, async (db) => {
        // The member's own membership FOR KEY SHARE before the rows that name it: a removal in flight is waited for.
        if (!(await PmMemberRepository.lockMembership(db, ctx, ctx.userId))) throw forbidden('You are no longer a member of this tenant.');
        const before = await read(db, ctx);
        await PmNotificationPreferenceRepository.reset(db, ctx, changes.flatMap((c) => ('reset' in c ? [c.type] : [])));
        for (const c of changes) {
            // guardrail-allow: n+1 — at most one write per kind of notification (seven).
            if (!('reset' in c)) await PmNotificationPreferenceRepository.set(db, ctx, c.type, { inApp: c.inApp, emailDelivery: c.email });
        }
        const after = await read(db, ctx);
        const described = (d: PreferencesData) => new Map(d.rows.map((r) => [r.type, { inApp: r.inApp, email: r.email, isDefault: r.isDefault }]));
        const [b, a] = [described(before), described(after)];
        const changed = PREFERENCE_TYPES.filter((t) => JSON.stringify(b.get(t)) !== JSON.stringify(a.get(t)));
        if (changed.length > 0) {
            await logEvent(db, ctx, {
                action: 'PM_NOTIFICATION_PREFERENCES_UPDATED',
                entityType: 'PmNotificationPreference',
                entityId: ctx.userId,
                details: `Updated notification preferences: ${changed.join(', ')}`,
                detailsJson: {
                    category: 'entity_lifecycle',
                    entityName: 'PmNotificationPreference',
                    operation: 'updated',
                    changedFields: [...changed],
                    before: Object.fromEntries(changed.map((t) => [t, b.get(t)])),
                    after: Object.fromEntries(changed.map((t) => [t, a.get(t)])),
                },
            });
        }
        return after;
    });
}
