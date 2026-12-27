'use client';

/**
 * The PM module's settings → Electrical design (Islestone module A34e;
 * Islestone's `src/components/settings/ElectricalDesignSettings.tsx`, sub-phase
 * 4.6a, same licensor; its owner decision 411): the workspace's one switch. On,
 * "New canvas" offers an electrical design and the solar single-line diagram,
 * and an electrical design shows its panel; off, neither, and every canvas made
 * before still opens, is edited and keeps its symbols. Off by default.
 *
 * It is read under `pm_admin.view` and written under `pm_admin.manage` on the
 * version it was read at (`If-Match`; none while nothing is saved). The switch is
 * enabled only where the server said the person may change it.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useSWRConfig } from 'swr';

import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { useToast } from '@/components/ui/hooks';
import { Switch } from '@/components/ui/switch';
import { pmSend } from '@/lib/pm/data/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { ElectricalDesignSettingsData } from '@/lib/pm/electrical/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { refusalText } from './settings-data';
import { WhoMayChange } from './WhoMayChange';

export const ELECTRICAL_DESIGN_SETTINGS_PATH = '/pm/electrical-design-settings';

export function ElectricalDesignSettings({ canManage, back }: { /** May this person turn it on and off (`pm_admin.manage`), asked on the server? */ canManage: boolean; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings.electricalDesign');
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const settings = useTenantSWR<ElectricalDesignSettingsData>(ELECTRICAL_DESIGN_SETTINGS_PATH);
    const [busy, setBusy] = useState(false);
    const data = settings.data;

    const put = async (enabled: boolean) => {
        if (!data) return;
        setBusy(true);
        try {
            await pmSend('PUT', apiUrl(ELECTRICAL_DESIGN_SETTINGS_PATH), { enabled }, data.version > 0 ? { ifMatch: data.version } : undefined);
            toast.success(enabled ? t('turnedOn') : t('turnedOff'));
        } catch (err) {
            toast.error(refusalText(err, t('failed')));
        } finally {
            setBusy(false);
            await mutate(apiUrl(ELECTRICAL_DESIGN_SETTINGS_PATH));
        }
    };

    return (
        <DashboardLayout header={{ title: t('title'), description: t('description'), back }} data-testid="pm-electrical-design-settings">
            {!canManage && <WhoMayChange>{t('readOnly')}</WhoMayChange>}
            {settings.error && <p role="alert">{refusalText(settings.error, t('loadFailed'))}</p>}
            {data && (
                <Card as="section" aria-labelledby="pm-electrical-design-heading" className="space-y-default">
                    <Heading level={2} id="pm-electrical-design-heading">
                        {t('switchHeading')}
                    </Heading>
                    <div className="flex items-start gap-default">
                        <Switch
                            id="pm-electrical-design-enabled"
                            checked={data.enabled}
                            disabled={!canManage || busy}
                            onCheckedChange={(v) => void put(v)}
                            aria-label={t('enabled')}
                        />
                        <div>
                            <p className="text-sm font-medium">{t('enabled')}</p>
                            <p className="text-xs text-content-muted">{t('enabledHelp')}</p>
                        </div>
                    </div>
                    <p className="text-xs text-content-muted">{t('offKeeps')}</p>
                </Card>
            )}
        </DashboardLayout>
    );
}
