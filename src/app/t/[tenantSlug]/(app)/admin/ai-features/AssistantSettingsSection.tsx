'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';

import type { AssistantSettingKey, AssistantSettings } from '@/app-layer/usecases/assistant-settings';
import { SettingRow } from '@/components/layout/SettingRow';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/error-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { apiRefusalMessage } from '@/lib/api-error';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const ROUTE = '/admin/ai-features/assistant';
const KEYS: readonly AssistantSettingKey[] = ['attachments', 'instructions'];

/**
 * What an owner allows the assistant to do. Rendered inside the page's
 * `admin.tenant_lifecycle` gate, which the route asks too. Each button sends
 * only the switch it moves.
 */
export function AssistantSettingsSection() {
    const t = useTranslations('admin.assistantSettings');
    const apiUrl = useTenantApiUrl();
    const [saving, setSaving] = useState<AssistantSettingKey | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const { data, error, mutate } = useTenantSWR<AssistantSettings>(ROUTE);

    async function change(key: AssistantSettingKey, next: boolean) {
        setSaving(key);
        setFailed(null);
        try {
            const res = await fetch(apiUrl(ROUTE), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ [key]: next }),
            });
            if (!res.ok) {
                const body: unknown = res.status >= 500 ? null : await res.json().catch(() => null);
                setFailed(apiRefusalMessage(body, t('saveFailedBody')));
                return;
            }
            await mutate();
        } catch {
            setFailed(t('saveFailedBody'));
        } finally {
            setSaving(null);
        }
    }

    return (
        <section className="space-y-default" data-testid="admin-assistant-settings">
            <div className="space-y-tight">
                <Heading level={2}>{t('heading')}</Heading>
                <p className="max-w-3xl text-sm text-content-muted">{t('intro')}</p>
            </div>

            {failed && (
                <InlineNotice variant="error" title={t('saveFailedHeading')}>
                    <span data-testid="assistant-settings-save-failed">{failed}</span>
                </InlineNotice>
            )}

            {error ? (
                <ErrorState title={t('loadFailed')} onRetry={() => void mutate()} />
            ) : (
                <div className="space-y-compact">
                    {KEYS.map((key) => {
                        const on = data?.[key];
                        return (
                            <ShadedRow key={key} padding="xl" data-testid={`assistant-setting-${key}`}>
                                <SettingRow
                                    title={<span className="text-sm font-medium text-content-emphasis">{t(`setting.${key}.name`)}</span>}
                                    titleAdornment={
                                        on !== undefined && (
                                            <StatusBadge variant={on ? 'success' : 'neutral'}>{on ? t('on') : t('off')}</StatusBadge>
                                        )
                                    }
                                    description={t(`setting.${key}.description`)}
                                    control={
                                        <Button
                                            variant="secondary"
                                            onClick={() => void change(key, !on)}
                                            disabled={on === undefined || saving !== null}
                                            data-testid={`assistant-setting-toggle-${key}`}
                                        >
                                            {on ? t('turnOff') : t('turnOn')}
                                        </Button>
                                    }
                                />
                            </ShadedRow>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
