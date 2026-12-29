/**
 * Settings, Calendar sync (Islestone module A18a; Islestone's
 * `calendar-sync-settings.ts`, sub-phase 3.3b, same licensor; its ADR 0011 §5
 * and owner decision 234): whether the workspace's members may sync their
 * calendars, under `pm_integrations.manage`, off until somebody turns it on.
 *
 * Turning the switch off takes every member's work items out of their calendar
 * (decision 239): each feed moves to DISCONNECTING in the same transaction and its
 * teardown is queued after the commit. What else Inflect puts there, the member's
 * own deadlines, is not this switch's (owner decision 856). The page shows how
 * many members have the feed on, never who.
 *
 * Microsoft 365's organisation-wide consent is Platform's
 * (`TenantCalendarConsent`, granted and withdrawn at Admin, Integrations): the
 * same app registration serves both, and a second grant can revoke the first.
 * It is read here, never written. Which provider this deployment offers and
 * whether the organisation has authorised it is one question, Platform's
 * (`assertCalendarConnectable`). Audited `CALENDAR_SYNC_SETTINGS_SET`.
 */
import type { CalendarProvider } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { PLATFORM_PROVIDER } from '@/app-layer/integrations/providers/pm-calendar/provider-name';
import { assertCanManageCalendarSync } from '@/app-layer/policies/pm/calendar-sync';
import { CalendarSyncRepository } from '@/app-layer/repositories/pm/CalendarSyncRepository';
import type { RequestContext } from '@/app-layer/types';
import { assertCalendarConnectable, readCalendarConnectability } from '@/app-layer/usecases/module-calendar';
import type { PrismaTx } from '@/lib/db-context';
import { isAppError } from '@/lib/errors/types';
import type { CalendarSyncSettingsView } from '@/lib/pm/calendar-sync/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';

import { enqueueTeardowns } from './calendar-sync-enqueue';

/** The most feeds one change of the switch moves at once; the run of each other one, which finds the switch off, moves it. */
export const SETTINGS_TEARDOWN_CAP = 5_000;

/** Whether a provider can be used in this workspace now. */
export type ProviderStanding = { usable: true } | { usable: false; reason: 'NOT_CONFIGURED' | 'MICROSOFT_NOT_AUTHORISED' };

export async function providerStanding(ctx: RequestContext, provider: CalendarProvider): Promise<ProviderStanding> {
    try {
        await assertCalendarConnectable(ctx, PLATFORM_PROVIDER[provider]);
        return { usable: true };
    } catch (err) {
        const reason = isAppError(err) ? (err.details as { reason?: string } | undefined)?.reason : undefined;
        if (reason === 'NOT_CONFIGURED') return { usable: false, reason };
        if (reason === 'ADMIN_CONSENT_NOT_GRANTED' || reason === 'ADMIN_CONSENT_WITHDRAWN') return { usable: false, reason: 'MICROSOFT_NOT_AUTHORISED' };
        throw err;
    }
}

/** What Platform says of the two providers, for the pages. */
export async function providerRefusals(ctx: RequestContext): Promise<Readonly<Record<CalendarProvider, 'NOT_CONFIGURED' | 'MICROSOFT_NOT_AUTHORISED' | null>>> {
    const all = await readCalendarConnectability(ctx);
    const of = (provider: CalendarProvider) => {
        const refusal = all.find((c) => c.provider === PLATFORM_PROVIDER[provider])?.refusal ?? null;
        return refusal === null || refusal === 'NOT_CONFIGURED' ? refusal : 'MICROSOFT_NOT_AUTHORISED';
    };
    return { GOOGLE: of('GOOGLE'), MICROSOFT: of('MICROSOFT') };
}

async function countsOf(db: PrismaTx, ctx: RequestContext) {
    const counts = await CalendarSyncRepository.countsByProvider(db, ctx);
    const connected = (provider: CalendarProvider) => counts.filter((c) => c.provider === provider && c.state === 'CONNECTED').reduce((n, c) => n + c._count._all, 0);
    return { google: connected('GOOGLE'), microsoft: connected('MICROSOFT'), removing: counts.filter((c) => c.state === 'DISCONNECTING').reduce((n, c) => n + c._count._all, 0) };
}

async function viewOf(ctx: RequestContext, row: { syncEnabled: boolean; version: number } | null, counts: Awaited<ReturnType<typeof countsOf>>): Promise<CalendarSyncSettingsView> {
    const refusals = await providerRefusals(ctx);
    return {
        syncEnabled: row?.syncEnabled ?? false,
        version: row?.version ?? 0,
        google: { configured: refusals.GOOGLE !== 'NOT_CONFIGURED', connected: counts.google },
        microsoft: { configured: refusals.MICROSOFT !== 'NOT_CONFIGURED', connected: counts.microsoft, consentGranted: refusals.MICROSOFT === null },
        removing: counts.removing,
    };
}

export async function getCalendarSyncSettings(ctx: RequestContext): Promise<CalendarSyncSettingsView> {
    await assertCanManageCalendarSync(ctx);
    const { row, counts } = await runInPmReadContext(ctx, async (db) => ({ row: await CalendarSyncRepository.settings(db, ctx), counts: await countsOf(db, ctx) }));
    return viewOf(ctx, row, counts);
}

/** Decision 234: "Allow members to sync their calendars". Off takes every member's work items out of theirs. */
export async function setCalendarSyncEnabled(ctx: RequestContext, input: { syncEnabled: boolean }): Promise<CalendarSyncSettingsView> {
    await assertCanManageCalendarSync(ctx);
    const out = await runInPmContext(ctx, async (db) => {
        const before = await CalendarSyncRepository.lockSettings(db, ctx);
        let row = before;
        let tornDown: string[] = [];
        if (before.syncEnabled !== input.syncEnabled) {
            row = await CalendarSyncRepository.setSyncEnabled(db, ctx, input.syncEnabled);
            if (!input.syncEnabled) {
                tornDown = (await CalendarSyncRepository.idsInState(db, ctx, 'CONNECTED', SETTINGS_TEARDOWN_CAP)).map((r) => r.id);
                await CalendarSyncRepository.markDisconnecting(db, ctx, tornDown);
            }
            await logEvent(db, ctx, {
                action: 'CALENDAR_SYNC_SETTINGS_SET',
                entityType: 'TenantCalendarSettings',
                entityId: ctx.tenantId,
                details: `Calendar sync turned ${input.syncEnabled ? 'on' : 'off'}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'TenantCalendarSettings', operation: 'updated', changedFields: ['syncEnabled'], after: { syncEnabled: input.syncEnabled } },
                metadata: { syncEnabled: input.syncEnabled, connectionsTornDown: tornDown.length },
            });
        }
        return { row, tornDown, counts: await countsOf(db, ctx) };
    });
    await enqueueTeardowns(ctx.tenantId, out.tornDown);
    return viewOf(ctx, out.row, out.counts);
}
