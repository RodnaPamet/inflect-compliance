'use client';

/**
 * The PM module's settings → Calendar sync (Islestone module A18c; Islestone's
 * `CalendarSyncSettings.tsx`, sub-phase 3.3b, same licensor; its ADR 0011 §5
 * and §6, owner decisions 234 and 237): "Allow members to sync their
 * calendars", and how many are connected, never who. Whether the person may
 * manage it (`pm_integrations.manage`) and whether the deployment opened it
 * are asked on the server; without either the page says so and reads nothing.
 *
 * Microsoft 365's organisation-wide consent is Platform's, one for the whole
 * workspace: this page says whether it is given and, to a person who may open
 * Admin → Integrations, links there. Islestone's page has the two buttons.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { useCalendarSyncSettings } from '@/components/pm/calendar-sync/use-calendar-sync';
import { Switch } from '@/components/ui/switch';
import { TextLink } from '@/components/ui/text-link';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { WhoMayChange } from './WhoMayChange';

export interface CalendarSyncSettingsProps {
    /** `pm_integrations.manage`. */
    canManage: boolean;
    /** The deployment's switch. */
    open: boolean;
    /** Whether the person may open Admin → Integrations. */
    integrations: boolean;
    back?: PageHeaderBack;
}

export function CalendarSyncSettings({ canManage, open, integrations, back }: CalendarSyncSettingsProps) {
    const t = useTranslations('modules.pm.calendarSync.settings');
    const tenantHref = useTenantHref();
    const { data, error, setEnabled } = useCalendarSyncSettings(canManage && open);
    const [busy, setBusy] = useState(false);

    const change = async (on: boolean) => {
        setBusy(true);
        await setEnabled(on);
        setBusy(false);
    };

    return (
        <DashboardLayout header={{ title: t('title'), description: t('description'), back }} data-testid="pm-calendar-sync-settings">
            {!open && <p className="text-sm text-content-muted">{t('closed')}</p>}
            {open && !canManage && <WhoMayChange unseen>{t('managersOnly')}</WhoMayChange>}
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {t('loadFailed')}
                </p>
            )}
            {data && (
                <Card as="section" aria-labelledby="pm-calendar-sync-switch" className="space-y-default">
                    <Heading level={2} id="pm-calendar-sync-switch">
                        {t('switchHeading')}
                    </Heading>
                    <div className="flex items-start justify-between gap-default">
                        <div>
                            <p className="text-sm font-medium text-content-emphasis">{t('allow')}</p>
                            <p className="text-xs text-content-muted">{t('allowHelp')}</p>
                        </div>
                        <Switch id="pm-calendar-sync-enabled" checked={data.syncEnabled} disabled={busy} onCheckedChange={(on) => void change(on)} aria-label={t('allow')} />
                    </div>
                    <p className="text-sm">{t('connected', { google: data.google.connected, microsoft: data.microsoft.connected })}</p>
                    {data.removing > 0 && <p className="text-sm text-content-muted">{t('removing', { count: data.removing })}</p>}
                    {!data.google.configured && !data.microsoft.configured && <p className="text-sm text-content-muted">{t('providerMissing')}</p>}
                </Card>
            )}
            {data?.microsoft.configured && (
                <Card as="section" aria-labelledby="pm-calendar-sync-microsoft" className="space-y-default">
                    <Heading level={2} id="pm-calendar-sync-microsoft">
                        {t('microsoftHeading')}
                    </Heading>
                    <p className="text-sm">{data.microsoft.consentGranted ? t('microsoftGranted') : t('microsoftNotGranted')}</p>
                    <p className="text-xs text-content-muted">{t('microsoftHelp')}</p>
                    {integrations && (
                        <TextLink href={tenantHref('/admin/integrations')} tone="underline" className="text-sm text-content-emphasis">
                            {t('openIntegrations')}
                        </TextLink>
                    )}
                </Card>
            )}
        </DashboardLayout>
    );
}
