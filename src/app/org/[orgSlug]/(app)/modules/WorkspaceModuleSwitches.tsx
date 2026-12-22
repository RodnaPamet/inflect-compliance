'use client';

/**
 * "Workspaces" on the organization's modules page (Inflect Business P12.3a):
 * each live workspace's switch for each module the organization holds
 * (U26: the organization's grant, the workspace may opt out).
 *
 * Every switch is one `PUT /api/org/:slug/modules` naming the workspace, the
 * module and the new state; the route is the one way to an opt-out
 * (`tests/guards/module-grant-single-seam.test.ts`). Switching a module off
 * reaches everybody in that workspace at once, so it asks first, naming the
 * module and the workspace, and says nothing is deleted. Switching one back
 * on saves at once: it gives the workspace nothing its organization was not
 * granted. Each switch saves on its own, so one failure is shown beside the
 * switch it belongs to.
 *
 * Only the modules the organization holds have switches: a module it was not
 * granted is the platform operator's, and the section says so.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Label } from '@/components/ui/label';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Switch } from '@/components/ui/switch';
import { Heading } from '@/components/ui/typography';
import { apiErrorMessage } from '@/lib/api-error';
import { useOrgApiUrl } from '@/lib/org-context-provider';
import type { OrgModuleSettings } from '@/app-layer/usecases/org-module-grants';
import type { GrantedModuleId } from '@/lib/modules/gate';

interface SwitchKey {
    tenantSlug: string;
    module: GrantedModuleId;
}

export function WorkspaceModuleSwitches({ initial }: { initial: OrgModuleSettings }) {
    const t = useTranslations('org.modules.switches');
    const tm = useTranslations('modules');
    const apiUrl = useOrgApiUrl();
    const [state, setState] = useState<OrgModuleSettings>(initial);
    const [busy, setBusy] = useState<SwitchKey | null>(null);
    const [error, setError] = useState<(SwitchKey & { message: string }) | null>(null);
    const [confirmingOff, setConfirmingOff] = useState<SwitchKey | null>(null);

    const workspaceName = (slug: string) => state.workspaces.find((w) => w.tenantSlug === slug)?.name ?? slug;

    function request(key: SwitchKey, on: boolean) {
        if (!on) {
            setConfirmingOff(key);
            return;
        }
        void save(key, false);
    }

    async function save(key: SwitchKey, optedOut: boolean) {
        setBusy(key);
        setError(null);
        try {
            const res = await fetch(apiUrl('/modules'), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tenantSlug: key.tenantSlug, module: key.module, optedOut }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError({ ...key, message: apiErrorMessage(body, t('saveFailed')) });
                return;
            }
            setState((s) => ({
                ...s,
                workspaces: s.workspaces.map((w) =>
                    w.tenantSlug !== key.tenantSlug
                        ? w
                        : {
                              ...w,
                              optedOut: optedOut
                                  ? [...w.optedOut.filter((m) => m !== key.module), key.module]
                                  : w.optedOut.filter((m) => m !== key.module),
                          },
                ),
            }));
        } catch {
            setError({ ...key, message: t('saveFailed') });
        } finally {
            setBusy(null);
        }
    }

    return (
        <Card data-testid="org-module-switches">
            <div className="space-y-default">
                <div>
                    <Heading level={2} className="mb-1">{t('title')}</Heading>
                    <p className="text-sm text-content-muted">{t('description')}</p>
                </div>

                {state.granted.length === 0 ? (
                    <InlineNotice variant="info" icon={null}>
                        <span data-testid="org-module-switches-no-grants">{t('grantsMissing')}</span>
                    </InlineNotice>
                ) : state.workspaces.length === 0 ? (
                    <p className="text-sm text-content-muted" data-testid="org-module-switches-no-workspaces">
                        {t('noWorkspaces')}
                    </p>
                ) : (
                    <ul className="space-y-default">
                        {state.workspaces.map((w) => (
                            <ShadedRow as="li" key={w.tenantSlug} data-testid={`org-module-switches-${w.tenantSlug}`}>
                                <p className="font-medium text-content-emphasis">{w.name}</p>
                                <div className="mt-2 flex flex-wrap gap-default">
                                    {state.granted.map((m) => {
                                        const key = { tenantSlug: w.tenantSlug, module: m };
                                        const id = `org-module-switch-${w.tenantSlug}-${m}`;
                                        const on = !w.optedOut.includes(m);
                                        return (
                                            <div key={m} className="flex items-center gap-compact">
                                                <Switch
                                                    id={id}
                                                    checked={on}
                                                    disabled={!state.canManage || busy !== null}
                                                    onCheckedChange={(next) => request(key, next)}
                                                    aria-label={t('switchLabel', {
                                                        module: tm(`names.${m}`),
                                                        workspace: w.name,
                                                    })}
                                                    data-testid={id}
                                                />
                                                <Label htmlFor={id} className="text-sm text-content-default">
                                                    {tm(`names.${m}`)}
                                                </Label>
                                            </div>
                                        );
                                    })}
                                </div>
                                {error && error.tenantSlug === w.tenantSlug && (
                                    <div className="mt-2">
                                        <InlineNotice variant="error" icon={null}>
                                            <span data-testid={`org-module-switch-error-${w.tenantSlug}-${error.module}`}>
                                                {error.message}
                                            </span>
                                        </InlineNotice>
                                    </div>
                                )}
                                {busy?.tenantSlug === w.tenantSlug && (
                                    <span className="sr-only" role="status">{t('saving')}</span>
                                )}
                            </ShadedRow>
                        ))}
                    </ul>
                )}
            </div>
            <ConfirmDialog
                showModal={confirmingOff !== null}
                setShowModal={(open) => {
                    if (!open) setConfirmingOff(null);
                }}
                tone="warning"
                title={
                    confirmingOff
                        ? t('confirmOff.title', {
                              module: tm(`names.${confirmingOff.module}`),
                              workspace: workspaceName(confirmingOff.tenantSlug),
                          })
                        : ''
                }
                description={
                    confirmingOff
                        ? t('confirmOff.body', {
                              module: tm(`names.${confirmingOff.module}`),
                              workspace: workspaceName(confirmingOff.tenantSlug),
                          })
                        : undefined
                }
                confirmLabel={t('confirmOff.confirm')}
                onConfirm={async () => {
                    if (confirmingOff) await save(confirmingOff, true);
                }}
                onCancel={() => setConfirmingOff(null)}
            />
        </Card>
    );
}
