'use client';

/**
 * Calendar sync's reads and writes in the browser (Islestone module A18c;
 * Islestone's `components/calendar-sync/use-calendar-sync.ts`, sub-phases 3.3b
 * and 3.3c, same licensor; its ADR 0011). Reads through `useTenantSWR` at the
 * routes' own paths; writes through `pmSend`, then the read again. Connecting
 * answers a provider URL the browser navigates to, or, where the person has a
 * calendar connected already, that their work items were added to it. Taking
 * them out removes events from the person's calendar, so it goes through the
 * undo toast and is sent when its window closes.
 *
 * Not here: Microsoft 365's organisation-wide consent, which Platform gives
 * and withdraws under Admin → Integrations.
 */
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { CalendarConnectionAction, CalendarProviderName, CalendarSyncSettingsView, MyCalendarSyncView } from '@/lib/pm/calendar-sync/types';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { leaveFor } from './navigate';

const query = (provider: CalendarProviderName) => `provider=${provider === 'GOOGLE' ? 'google' : 'microsoft'}`;

export const CALENDAR_SYNC_PATHS = {
    settings: '/pm/calendar-sync-settings',
    connect: (provider: CalendarProviderName) => `/pm/calendar-sync/connect?${query(provider)}`,
    connections: '/pm/calendar-sync/connections',
    /** One connection of the caller's: DELETE disconnects, POST `{ action }` resyncs or recreates. */
    connection: (provider: CalendarProviderName) => `/pm/calendar-sync/connections?${query(provider)}`,
} as const;

const refusal = (err: unknown, fallback: string): string => (err instanceof ApiClientError && err.reason ? err.reason : fallback);

/** The person's own connections, with connect, disconnect, "Resync" and "Recreate". */
export function useMyCalendarSync() {
    const tMember = useTranslations('modules.pm.calendarSync.member');
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const triggerUndo = useToastWithUndo();
    const { data, error, mutate } = useTenantSWR<MyCalendarSyncView>(CALENDAR_SYNC_PATHS.connections);

    const connect = useCallback(
        async (provider: CalendarProviderName) => {
            try {
                const started = await pmSend<{ authorizeUrl?: string }>('POST', apiUrl(CALENDAR_SYNC_PATHS.connect(provider)));
                if (started.authorizeUrl) {
                    leaveFor(started.authorizeUrl);
                    return;
                }
                toast.success(tMember('added'));
            } catch (err) {
                toast.error(refusal(err, tMember('connectFailed')));
            }
            await mutate();
        },
        [apiUrl, mutate, tMember, toast],
    );

    const disconnect = useCallback(
        (provider: CalendarProviderName, opts: { eventsStay?: boolean } = {}) => {
            triggerUndo({
                // Nothing reaches the calendar of a connection that has ended: its events stay there.
                message: tMember(opts.eventsStay ? 'forgetToast' : 'disconnectToast'),
                undoMessage: tMember('undo'),
                action: () => pmSend('DELETE', apiUrl(CALENDAR_SYNC_PATHS.connection(provider))),
                onCommit: () => {
                    void mutate();
                },
                onError: (err) => {
                    void mutate();
                    toast.error(refusal(err, tMember('disconnectFailed')));
                },
            });
        },
        [apiUrl, mutate, tMember, toast, triggerUndo],
    );

    // Its decision 232: both are sent at once, for they put events back and remove nothing.
    const act = useCallback(
        async (provider: CalendarProviderName, action: CalendarConnectionAction) => {
            try {
                await pmSend('POST', apiUrl(CALENDAR_SYNC_PATHS.connection(provider)), { action });
                toast.success(action === 'resync' ? tMember('resyncQueued') : tMember('recreateQueued'));
            } catch (err) {
                toast.error(refusal(err, tMember('actFailed')));
            } finally {
                await mutate();
            }
        },
        [apiUrl, mutate, tMember, toast],
    );

    return { data, error, connect, disconnect, act };
}

/** The workspace's switch and counts; nothing is read unless `enabled`. */
export function useCalendarSyncSettings(enabled: boolean) {
    const tSettings = useTranslations('modules.pm.calendarSync.settings');
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const { data, error, mutate } = useTenantSWR<CalendarSyncSettingsView>(enabled ? CALENDAR_SYNC_PATHS.settings : null);

    const setEnabled = useCallback(
        async (syncEnabled: boolean) => {
            try {
                await pmSend('PUT', apiUrl(CALENDAR_SYNC_PATHS.settings), { syncEnabled });
                toast.success(syncEnabled ? tSettings('turnedOn') : tSettings('turnedOff'));
            } catch (err) {
                toast.error(refusal(err, tSettings('failed')));
            } finally {
                await mutate();
            }
        },
        [apiUrl, mutate, tSettings, toast],
    );

    return { data, error, setEnabled };
}
