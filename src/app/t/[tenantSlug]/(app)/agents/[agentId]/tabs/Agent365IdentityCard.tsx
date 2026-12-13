'use client';

/**
 * MICROSOFT AGENT 365 (#6337) — the agent's Entra agent identity in the
 * customer's own tenant, on the register page.
 *
 * Register creates the identity through the workspace's blueprint connection,
 * with the agent's owner as sponsor; Remove deletes it in Entra; a retired
 * agent whose identity Entra did not confirm disabled is offered the retry.
 *
 * THE CARD OFFERS AN ACT ONLY WHERE THE SERVER TAKES IT. `offers` is the
 * server's own answer for this viewer (`getAgentEntraIdentity`), ANDed with
 * `canManageRegistry`, the page's edge-aware answer for the register key. The
 * server's refusal sentences (an owner not found in the directory, Graph
 * refusing) are shown as they come.
 */
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { CopyText } from '@/components/ui/copy-text';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { SkeletonCard } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { apiErrorMessage } from '@/lib/api-error';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import type { AgentTabProps } from './types';
import { WorkIqConnectSection } from './WorkIqConnectSection';

type IdentityState = 'NONE' | 'PENDING' | 'ACTIVE' | 'DISABLED' | 'DELETED';

/** `AgentEntraIdentityPageView`, as it arrives over JSON. */
interface PageView {
    identity: {
        state: IdentityState;
        entraObjectId: string | null;
        registeredAt: string | null;
        disabledAt: string | null;
        deletedAt: string | null;
    };
    connection: 'CONNECTED' | 'NONE' | 'AMBIGUOUS';
    agentRetired: boolean;
    offers: { register: boolean; remove: boolean; retryDisable: boolean };
}

const BADGE: Record<IdentityState, 'neutral' | 'info' | 'success' | 'warning'> = {
    NONE: 'neutral',
    PENDING: 'info',
    ACTIVE: 'success',
    DISABLED: 'warning',
    DELETED: 'neutral',
};

export function Agent365IdentityCard({
    agentId,
    refreshToken,
    canManageRegistry,
}: AgentTabProps & { canManageRegistry: boolean }) {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const path = `/admin/agents/${agentId}/agent-365`;
    const { data, error, isLoading, mutate } = useTenantSWR<PageView>(path);
    useEffect(() => {
        void mutate();
    }, [refreshToken, mutate]);

    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);
    const [confirmingRemove, setConfirmingRemove] = useState(false);

    if (isLoading && !data) return <SkeletonCard lines={3} />;

    const act = async (method: 'POST' | 'PATCH' | 'DELETE', done: string, failed: string) => {
        setBusy(true);
        setActionError(null);
        let message: string | null = null;
        try {
            const res = await fetch(apiUrl(path), { method });
            if (!res.ok) message = apiErrorMessage(await res.json().catch(() => null), failed);
        } catch {
            message = failed;
        }
        setBusy(false);
        if (message !== null) {
            setActionError(message);
            throw new Error(message);
        }
        toast.success(done);
        await mutate();
    };

    const offers = {
        register: canManageRegistry && Boolean(data?.offers.register),
        remove: canManageRegistry && Boolean(data?.offers.remove),
        retryDisable: canManageRegistry && Boolean(data?.offers.retryDisable),
    };
    const identity = data?.identity;

    return (
        <Card as="section" className="space-y-default" data-testid="agent-365-identity">
            <Heading level={2}>{t('agentDetail.agent365.heading')}</Heading>
            <p className="text-sm text-content-muted">{t('agentDetail.agent365.intro')}</p>

            {error || !data || !identity ? (
                <InlineNotice variant="error">{t('agentDetail.agent365.loadError')}</InlineNotice>
            ) : (
                <>
                    <div className="flex flex-wrap items-center gap-compact text-sm">
                        <StatusBadge variant={BADGE[identity.state]} size="sm" data-testid="agent-365-state">
                            {t(`agentDetail.agent365.state.${identity.state}`)}
                        </StatusBadge>
                        {identity.registeredAt && identity.state !== 'DELETED' && (
                            <span className="text-xs text-content-muted">
                                {t('agentDetail.agent365.registeredOn', { at: formatDateTime(identity.registeredAt) })}
                            </span>
                        )}
                        {identity.disabledAt && (
                            <span className="text-xs text-content-muted">
                                {t('agentDetail.agent365.disabledOn', { at: formatDateTime(identity.disabledAt) })}
                            </span>
                        )}
                    </div>

                    {identity.entraObjectId && identity.state !== 'DELETED' && (
                        <div className="flex flex-wrap items-center gap-compact text-sm">
                            <span className="text-content-muted">{t('agentDetail.agent365.objectId')}</span>
                            <CopyText value={identity.entraObjectId} className="font-mono text-content-emphasis">
                                {identity.entraObjectId}
                            </CopyText>
                        </div>
                    )}

                    {data.connection === 'NONE' && (identity.state === 'NONE' || identity.state === 'DELETED') && (
                        <InlineNotice variant="info" icon={null} data-testid="agent-365-no-connection">
                            {t('agentDetail.agent365.connectionMissing')}
                        </InlineNotice>
                    )}
                    {data.connection === 'AMBIGUOUS' && (
                        <InlineNotice variant="warning" data-testid="agent-365-ambiguous">
                            {t('agentDetail.agent365.ambiguousConnection')}
                        </InlineNotice>
                    )}
                    {data.agentRetired && identity.state === 'ACTIVE' && (
                        <InlineNotice variant="warning" data-testid="agent-365-retired-still-enabled">
                            {t('agentDetail.agent365.retiredStillEnabled')}
                        </InlineNotice>
                    )}

                    {actionError && !confirmingRemove && (
                        <InlineNotice variant="error" data-testid="agent-365-error">
                            {actionError}
                        </InlineNotice>
                    )}

                    {(offers.register || offers.retryDisable || offers.remove) && (
                        <div className="flex flex-wrap gap-compact">
                            {offers.register && (
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    loading={busy}
                                    onClick={() => void act('POST', t('agentDetail.agent365.registered'), t('agentDetail.agent365.registerFailed')).catch(() => undefined)}
                                    data-testid="agent-365-register"
                                >
                                    {t('agentDetail.agent365.register')}
                                </Button>
                            )}
                            {offers.retryDisable && (
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    loading={busy}
                                    onClick={() => void act('PATCH', t('agentDetail.agent365.disabled'), t('agentDetail.agent365.disableFailed')).catch(() => undefined)}
                                    data-testid="agent-365-retry-disable"
                                >
                                    {t('agentDetail.agent365.retryDisable')}
                                </Button>
                            )}
                            {offers.remove && (
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => {
                                        setActionError(null);
                                        setConfirmingRemove(true);
                                    }}
                                    data-testid="agent-365-remove"
                                >
                                    {t('agentDetail.agent365.remove')}
                                </Button>
                            )}
                        </div>
                    )}

                    {/* Step 5a: Work IQ needs the agent's ACTIVE identity. */}
                    {identity.state === 'ACTIVE' && !data.agentRetired && <WorkIqConnectSection agentId={agentId} />}
                </>
            )}

            <ConfirmDialog
                showModal={confirmingRemove}
                setShowModal={(open) => {
                    const next = typeof open === 'function' ? open(confirmingRemove) : open;
                    if (!next) setConfirmingRemove(false);
                }}
                tone="danger"
                confirmLabel={t('agentDetail.agent365.removeConfirm')}
                cancelLabel={t('agentDetail.agent365.cancel')}
                title={t('agentDetail.agent365.removeTitle')}
                description={
                    <>
                        {t('agentDetail.agent365.removeBody')}
                        {actionError && (
                            <span role="alert" className="mt-2 block text-content-error" data-testid="agent-365-remove-error">
                                {actionError}
                            </span>
                        )}
                    </>
                }
                onConfirm={async () => {
                    await act('DELETE', t('agentDetail.agent365.removed'), t('agentDetail.agent365.removeFailed'));
                    setConfirmingRemove(false);
                }}
            />
        </Card>
    );
}
