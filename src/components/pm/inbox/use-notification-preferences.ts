'use client';

/**
 * The person's own notification preferences in the browser (Islestone module
 * A12e; the read and write of Islestone's `NotificationPreferencesView.tsx`,
 * same licensor): read from `GET /pm/notification-preferences`, one kind saved
 * at a time, and the server's answer to the save shown as it is.
 */
import type { EmailDelivery } from '@prisma/client';
import { useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';

import { useToast } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { PreferenceType, PreferencesData } from '@/lib/modules/pm/notification-preferences';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const PATH = '/pm/notification-preferences';

/** One kind's new choice, or back to its default. */
export type PreferenceChangeBody = { type: PreferenceType; inApp: boolean; email: EmailDelivery } | { type: PreferenceType; reset: true };

export function useNotificationPreferences(initial: PreferencesData) {
    const t = useTranslations('modules.pm.inbox.preferences');
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const { data, error, mutate } = useTenantSWR<PreferencesData>(PATH);
    /** The kind being saved: its controls wait for the answer. */
    const [saving, setSaving] = useState<PreferenceType | null>(null);

    const save = useCallback(
        async (change: PreferenceChangeBody) => {
            setSaving(change.type);
            try {
                await mutate(await pmSend<PreferencesData>('PUT', apiUrl(PATH), { rows: [change] }), { revalidate: false });
                toast.success(t('saved'));
            } catch (err) {
                toast.error(err instanceof ApiClientError && err.reason ? err.reason : t('failed'));
                await mutate();
            } finally {
                setSaving(null);
            }
        },
        [apiUrl, mutate, t, toast],
    );

    return { rows: (data ?? initial).rows, loadFailed: error !== undefined, saving, save };
}
