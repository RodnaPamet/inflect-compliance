'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ErrorState } from '@/components/ui/error-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { SettingRow } from '@/components/layout/SettingRow';
import { ShadedRow } from '@/components/ui/shaded-row';
import { apiRefusalMessage } from '@/lib/api-error';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { Agent365TelemetrySetting } from '@/app-layer/usecases/agent-365-telemetry-setting';

/**
 * The OWNER's switch for sending this workspace's agent runs to Microsoft
 * Agent 365 observability (Step 3 of
 * `docs/microsoft-agent-365-integration-design.md`, #6338).
 *
 * Rendered inside the page's `admin.tenant_lifecycle` gate, as the route
 * behind it is. It renders NOTHING while the workspace has no Agent 365
 * connection and the export is off: an owner who does not use Agent 365 is
 * not asked about it. Turning it on needs the box ticked, which says in plain
 * words what is sent and where; turning it off is always one click.
 */
export function Agent365TelemetrySection() {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const [saving, setSaving] = useState(false);
    const [acknowledged, setAcknowledged] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const { data, error, isLoading, mutate } = useTenantSWR<{ setting: Agent365TelemetrySetting }>(
        '/admin/agent-365-telemetry',
    );
    const setting = data?.setting;

    if (error) {
        return (
            <ErrorState
                title={t('agent365Telemetry.loadFailed')}
                onRetry={() => {
                    void mutate();
                }}
            />
        );
    }
    if (!setting || (setting.connection === 'NONE' && !setting.enabled)) return null;

    async function change(next: boolean) {
        setSaving(true);
        setFailed(null);
        try {
            const res = await fetch(apiUrl('/admin/agent-365-telemetry'), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(next ? { enabled: true, acknowledged } : { enabled: false }),
            });
            if (!res.ok) {
                const body: unknown = res.status >= 500 ? null : await res.json().catch(() => null);
                setFailed(apiRefusalMessage(body, t('agent365Telemetry.saveFailedBody')));
                return;
            }
            setAcknowledged(false);
            await mutate();
        } catch {
            setFailed(t('agent365Telemetry.saveFailedBody'));
        } finally {
            setSaving(false);
        }
    }

    const mayTurnOn = setting.connection === 'CONNECTED' && acknowledged;

    return (
        <section className="space-y-default" data-testid="admin-agent-365-telemetry">
            <div className="space-y-tight">
                <Heading level={2}>{t('agent365Telemetry.heading')}</Heading>
                <p className="max-w-3xl text-sm text-content-muted">{t('agent365Telemetry.intro')}</p>
            </div>

            <div className="space-y-compact">
                <Heading level={3}>{t('agent365Telemetry.termsHeading')}</Heading>
                <ul className="max-w-3xl list-disc space-y-tight pl-5 text-sm text-content-default" data-testid="agent-365-telemetry-terms">
                    <li>{t('agent365Telemetry.termWhat')}</li>
                    <li>{t('agent365Telemetry.termNotRetained')}</li>
                    <li>{t('agent365Telemetry.termWhich')}</li>
                    <li>{t('agent365Telemetry.termWhere')}</li>
                    <li>{t('agent365Telemetry.termOff')}</li>
                </ul>
            </div>

            {failed && (
                <InlineNotice variant="error" title={t('agent365Telemetry.saveFailedHeading')}>
                    <span data-testid="agent-365-telemetry-save-failed">{failed}</span>
                </InlineNotice>
            )}

            {setting.connection === 'AMBIGUOUS' && (
                <InlineNotice variant="warning">
                    <span data-testid="agent-365-telemetry-ambiguous">{t('agent365Telemetry.ambiguous')}</span>
                </InlineNotice>
            )}
            {setting.connection === 'NONE' && setting.enabled && (
                <InlineNotice variant="warning">
                    <span data-testid="agent-365-telemetry-disconnected">{t('agent365Telemetry.disconnected')}</span>
                </InlineNotice>
            )}
            {setting.enabled && setting.activeIdentities === 0 && (
                <InlineNotice variant="info">
                    <span data-testid="agent-365-telemetry-no-identities">{t('agent365Telemetry.identitiesMissing')}</span>
                </InlineNotice>
            )}

            {setting.recent.lastProblem && (
                <InlineNotice variant="warning" title={t('agent365Telemetry.problemHeading')}>
                    <span data-testid="agent-365-telemetry-problem">{problemText(t, setting.recent.lastProblem.reason)}</span>
                </InlineNotice>
            )}

            <ShadedRow padding="xl" data-testid="agent-365-telemetry-switch">
                <SettingRow
                    title={<span className="text-sm font-medium text-content-emphasis">{t('agent365Telemetry.heading')}</span>}
                    titleAdornment={
                        <StatusBadge variant={setting.enabled ? 'success' : 'neutral'}>
                            {setting.enabled ? t('agent365Telemetry.on') : t('agent365Telemetry.off')}
                        </StatusBadge>
                    }
                    control={
                        <Button
                            variant="secondary"
                            onClick={() => void change(!setting.enabled)}
                            disabled={isLoading || saving || (!setting.enabled && !mayTurnOn)}
                            data-testid="agent-365-telemetry-toggle"
                        >
                            {setting.enabled ? t('agent365Telemetry.turnOff') : t('agent365Telemetry.turnOn')}
                        </Button>
                    }
                />
                {!setting.enabled && (
                    <label className="mt-compact flex max-w-3xl items-start gap-compact text-sm text-content-default">
                        <Checkbox
                            id="agent-365-telemetry-acknowledge"
                            size="sm"
                            checked={acknowledged}
                            onCheckedChange={(v) => setAcknowledged(v === true)}
                        />
                        <span>{t('agent365Telemetry.acknowledge')}</span>
                    </label>
                )}
                {(setting.recent.sent > 0 || setting.recent.notSent > 0) && (
                    <p className="mt-compact text-xs text-content-muted" data-testid="agent-365-telemetry-recent">
                        {t('agent365Telemetry.recent', { sent: setting.recent.sent, notSent: setting.recent.notSent })}
                    </p>
                )}
                {setting.enabled && setting.pendingExports > 0 && (
                    <p className="mt-compact text-xs text-content-muted" data-testid="agent-365-telemetry-pending">
                        {t('agent365Telemetry.pending', { count: setting.pendingExports })}
                    </p>
                )}
            </ShadedRow>
        </section>
    );
}

/** Why the latest run was not sent, in the reader's words, from Inflect's own code. */
function problemText(t: (key: string, values?: Record<string, string | number>) => string, reason: string | null): string {
    if (reason === 'MISSING_OTELWRITE_ROLE') return t('agent365Telemetry.problem.otelWrite');
    if (reason === 'TENANT_NOT_ELIGIBLE' || reason === 'TENANT_NOT_LICENSED') return t('agent365Telemetry.problem.notEligible');
    if (reason && /TOKEN/.test(reason)) return t('agent365Telemetry.problem.token');
    return t('agent365Telemetry.problem.other', { code: reason ?? 'UNKNOWN' });
}
