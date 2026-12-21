'use client';

/**
 * "Agent code execution": the workspace's own switch for whether its agents
 * may run code (`run_code`), below "Managed Agents engine" (Step 4 of
 * `docs/agent-code-execution-design.md`, "Who may use it", keys 1 and 2).
 *
 * ═══ WHO SEES WHAT ═══
 *
 * Every admin reads it (`GET /admin/code-execution` is `admin.view`); only an
 * owner changes it (`PUT` is `admin.tenant_lifecycle`, and the usecase also
 * refuses an API key, an agent and a job). An admin sees the state and one
 * sentence naming who can change it, never a control that would 403.
 *
 * ═══ WHEN THE OPERATOR DECIDES INSTEAD ═══
 *
 * With `AGENT_CODE_EXECUTION` set, the deployment decides for every workspace
 * and the toggle is not read. The section then shows the effective state, says
 * the operator decided, and disables the button: pressing it would change a
 * stored choice and nothing that runs.
 *
 * ═══ WHEN THE PLAN DOES NOT INCLUDE IT ═══
 *
 * Owner decision D-CX-7: the Pro and Enterprise plans include agent code
 * execution. On any other plan the section says so and offers no Turn on (the
 * server refuses it, `CODE_EXECUTION_NOT_ENTITLED`); a stored "on" can still be
 * turned off.
 *
 * On is one of four keys, never the only one: the description says an agent
 * also needs the tool granted in the register and named by an approved
 * profile version.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/error-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { SettingRow } from '@/components/layout/SettingRow';
import { apiRefusalMessage } from '@/lib/api-error';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { usePermissions, useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { CodeExecutionBasis, DeploymentSwitch } from '@/lib/agentic/agent-switches';

/** The response of `GET /api/t/{slug}/admin/code-execution`. */
export interface CodeExecutionSwitchPayload {
    setting: {
        enabled: boolean;
        deployment: DeploymentSwitch;
        /** Whether the workspace's plan includes the capability (D-CX-7: Pro and Enterprise). */
        planIncludes: boolean;
        effective: { on: boolean; basis: CodeExecutionBasis };
    };
}

/** Which control a viewer gets. */
export type CodeExecutionSwitchControl = 'read-only' | 'operator-decides' | 'plan-excludes' | 'editable';

export function codeExecutionSwitchControl(
    setting: CodeExecutionSwitchPayload['setting'],
    canChange: boolean,
): CodeExecutionSwitchControl {
    if (!canChange) return 'read-only';
    // The toggle is read only while the variable is unset.
    if (setting.deployment !== 'UNSET') return 'operator-decides';
    // The plan refuses turning it on; a stored "on" can still be turned off.
    if (!setting.planIncludes && !setting.enabled) return 'plan-excludes';
    return 'editable';
}

export function CodeExecutionSwitchSection() {
    const t = useTranslations('admin.codeExecutionSwitch');
    const apiUrl = useTenantApiUrl();
    const canChange = usePermissions().admin.tenant_lifecycle;
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const { data, error, isLoading, mutate } = useTenantSWR<CodeExecutionSwitchPayload>('/admin/code-execution');

    if (error && !data) {
        return (
            <section id="code-execution" data-testid="code-execution-switch">
                <ErrorState title={t('loadFailed')} onRetry={() => { void mutate(); }} />
            </section>
        );
    }
    const setting = data?.setting;
    if (!setting) return null;

    const control = codeExecutionSwitchControl(setting, canChange);
    const on = setting.effective.on;

    async function change(next: boolean) {
        setSaving(true);
        setFailed(null);
        try {
            const res = await fetch(apiUrl('/admin/code-execution'), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled: next }),
            });
            if (!res.ok) {
                const body: unknown = res.status >= 500 ? null : await res.json().catch(() => null);
                setFailed(apiRefusalMessage(body, t('saveFailedBody')));
                return;
            }
            await mutate().catch(() => undefined);
        } catch {
            setFailed(t('saveFailedBody'));
        } finally {
            setSaving(false);
        }
    }

    return (
        <section id="code-execution" data-testid="code-execution-switch" data-control={control} data-basis={setting.effective.basis}>
            <Card className="space-y-default p-6">
                <SettingRow
                    title={<Heading level={2}>{t('heading')}</Heading>}
                    titleAdornment={
                        <StatusBadge variant={on ? 'success' : 'neutral'}>
                            <span data-testid="code-execution-switch-state">{on ? t('on') : t('off')}</span>
                        </StatusBadge>
                    }
                    description={t('description')}
                    control={
                        control === 'read-only' ? null : (
                            <Button
                                variant="secondary"
                                onClick={() => void change(!setting.enabled)}
                                disabled={isLoading || saving || control === 'operator-decides' || control === 'plan-excludes'}
                                data-testid="code-execution-switch-toggle"
                            >
                                {setting.enabled ? t('turnOff') : t('turnOn')}
                            </Button>
                        )
                    }
                />

                {failed && (
                    <InlineNotice variant="error" title={t('saveFailedHeading')}>
                        <span data-testid="code-execution-switch-save-failed">{failed}</span>
                    </InlineNotice>
                )}

                {/* The plan does not include it (D-CX-7): say which plans do. */}
                {!setting.planIncludes && setting.deployment !== 'OFF' && (
                    <InlineNotice variant="info">
                        <span data-testid="code-execution-switch-plan" className="block">
                            {t('planExcludes')}
                        </span>
                    </InlineNotice>
                )}

                {/* The operator decides for every workspace: say so, and what
                    the stored choice will do once they stop. */}
                {setting.deployment !== 'UNSET' && (
                    <InlineNotice variant="info">
                        <span data-testid="code-execution-switch-operator" className="block">
                            {t(setting.deployment === 'ON' ? 'operatorOn' : 'operatorOff')}
                        </span>
                        {control !== 'read-only' && (
                            <span data-testid="code-execution-switch-stored" className="mt-1 block">
                                {t(setting.enabled ? 'storedOn' : 'storedOff')}
                            </span>
                        )}
                    </InlineNotice>
                )}

                {control === 'read-only' && (
                    <p className="text-sm text-content-muted" data-testid="code-execution-switch-owner-only">
                        {t('ownerOnly')}
                    </p>
                )}
            </Card>
        </section>
    );
}
