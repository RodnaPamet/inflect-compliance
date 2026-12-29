'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { CHAT_KEEP_DAYS, type ChatKeepDays } from '@/app-layer/ai/assistant/limits';
import type { AssistantSettingKey, AssistantSettings } from '@/app-layer/usecases/assistant-settings';
import { SettingRow } from '@/components/layout/SettingRow';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/error-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import { apiRefusalMessage } from '@/lib/api-error';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const ROUTE = '/admin/ai-features/assistant';
const SWITCHES = ['attachments', 'instructions', 'memory', 'chats'] as const satisfies readonly AssistantSettingKey[];

/**
 * What an owner allows the assistant to do. Rendered inside the page's
 * `admin.tenant_lifecycle` gate, which the route asks too. Each control sends
 * only what it moves. A shorter period deletes people's chats, so it asks first.
 */
export function AssistantSettingsSection() {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const [saving, setSaving] = useState<AssistantSettingKey | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [shorter, setShorter] = useState<ChatKeepDays | null>(null);
    const { data, error, mutate } = useTenantSWR<AssistantSettings>(ROUTE);

    async function change(key: AssistantSettingKey, next: boolean | ChatKeepDays) {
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
                setFailed(apiRefusalMessage(body, t('assistantSettings.saveFailedBody')));
                return;
            }
            await mutate();
        } catch {
            setFailed(t('assistantSettings.saveFailedBody'));
        } finally {
            setSaving(null);
        }
    }

    return (
        <section className="space-y-default" data-testid="admin-assistant-settings">
            <div className="space-y-tight">
                <Heading level={2}>{t('assistantSettings.heading')}</Heading>
                <p className="max-w-3xl text-sm text-content-muted">{t('assistantSettings.intro')}</p>
            </div>

            {failed && (
                <InlineNotice variant="error" title={t('assistantSettings.saveFailedHeading')}>
                    <span data-testid="assistant-settings-save-failed">{failed}</span>
                </InlineNotice>
            )}

            {error ? (
                <ErrorState title={t('assistantSettings.loadFailed')} onRetry={() => void mutate()} />
            ) : (
                <div className="space-y-compact">
                    {SWITCHES.map((key) => {
                        const on = data?.[key];
                        return (
                            <ShadedRow key={key} padding="xl" data-testid={`assistant-setting-${key}`}>
                                <SettingRow
                                    title={<span className="text-sm font-medium text-content-emphasis">{t(`assistantSettings.setting.${key}.name`)}</span>}
                                    titleAdornment={
                                        on !== undefined && (
                                            <StatusBadge variant={on ? 'success' : 'neutral'}>{on ? t('assistantSettings.on') : t('assistantSettings.off')}</StatusBadge>
                                        )
                                    }
                                    description={t(`assistantSettings.setting.${key}.description`)}
                                    control={
                                        <Button
                                            variant="secondary"
                                            onClick={() => void change(key, !on)}
                                            disabled={on === undefined || saving !== null}
                                            data-testid={`assistant-setting-toggle-${key}`}
                                        >
                                            {on ? t('assistantSettings.turnOff') : t('assistantSettings.turnOn')}
                                        </Button>
                                    }
                                />
                            </ShadedRow>
                        );
                    })}
                    {data?.chatKeepDays !== undefined && (
                        <ShadedRow padding="xl" data-testid="assistant-setting-chatKeepDays">
                            <SettingRow
                                title={<span className="text-sm font-medium text-content-emphasis">{t('assistantSettings.keep.name')}</span>}
                                description={t('assistantSettings.keep.description')}
                                control={
                                    <ToggleGroup
                                        ariaLabel={t('assistantSettings.keep.name')}
                                        options={CHAT_KEEP_DAYS.map((days) => ({ value: String(days), label: t('assistantSettings.keep.days', { days }), disabled: saving !== null }))}
                                        selected={String(data.chatKeepDays)}
                                        selectAction={(value) => {
                                            const days = CHAT_KEEP_DAYS.find((d) => String(d) === value);
                                            if (days === undefined || days === data.chatKeepDays) return;
                                            if (days < data.chatKeepDays) setShorter(days);
                                            else void change('chatKeepDays', days);
                                        }}
                                    />
                                }
                            />
                        </ShadedRow>
                    )}
                </div>
            )}
            <ConfirmDialog
                showModal={shorter !== null}
                setShowModal={() => setShorter(null)}
                title={t('assistantSettings.keep.confirmTitle', { days: shorter ?? 0 })}
                description={t('assistantSettings.keep.confirmBody', { days: shorter ?? 0 })}
                tone="danger"
                confirmLabel={t('assistantSettings.keep.confirm')}
                cancelLabel={t('assistantSettings.keep.cancel')}
                onConfirm={() => (shorter === null ? undefined : change('chatKeepDays', shorter))}
            />
        </section>
    );
}
