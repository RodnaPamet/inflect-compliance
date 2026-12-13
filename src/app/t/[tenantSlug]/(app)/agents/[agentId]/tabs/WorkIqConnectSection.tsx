'use client';

/**
 * MICROSOFT AGENT 365, STEP 5a — "Connect Microsoft for Work IQ", inside the
 * agent's Agent 365 card.
 *
 * The member signs in at Microsoft through the customer's own sign-in app; the
 * token Entra issues is held for the member's NEXT run only and erased when
 * that run settles (owner decisions of 2026-12-13). The section shows whether
 * the member holds one and until when, never the token.
 *
 * It renders nothing unless the workspace's connection names a Work IQ sign-in
 * app, and offers Connect only where the server says this viewer may
 * (`mayConnect`: a person with the role-tier write). The outcome of a round
 * trip arrives as `?workiq=<outcome>` from the callback, one sentence each.
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { apiErrorMessage } from '@/lib/api-error';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { leaveForMicrosoft } from './leave-for-microsoft';

/** `WorkIqStatus`, as it arrives over JSON. */
interface WorkIqStatusView {
    availability: 'AVAILABLE' | 'NO_CONNECTION' | 'AMBIGUOUS_CONNECTION' | 'CONNECTION_UNREADABLE' | 'NOT_CONFIGURED';
    staged: { expiresAt: string } | null;
    mayConnect: boolean;
}

const OUTCOMES = [
    'connected',
    'flow_invalid',
    'declined',
    'not_available',
    'consent_required',
    'exchange_failed',
    'not_your_account',
    'no_directory_match',
] as const;
type Outcome = (typeof OUTCOMES)[number];

function isOutcome(value: string | null): value is Outcome {
    return value !== null && (OUTCOMES as readonly string[]).includes(value);
}

export function WorkIqConnectSection({ agentId }: { agentId: string }) {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const params = useSearchParams();
    const outcome = params?.get('workiq') ?? null;
    const { data, mutate } = useTenantSWR<WorkIqStatusView>('/agent-365/work-iq');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (outcome) void mutate();
    }, [outcome, mutate]);

    if (!data || data.availability !== 'AVAILABLE') return null;

    const connect = async () => {
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(apiUrl(`/agent-365/work-iq?agentId=${encodeURIComponent(agentId)}`), { method: 'POST' });
            const body = (await res.json().catch(() => null)) as { authorizeUrl?: unknown } | null;
            if (res.ok && typeof body?.authorizeUrl === 'string') {
                leaveForMicrosoft(body.authorizeUrl);
                return;
            }
            setError(apiErrorMessage(body, t('agentDetail.workIq.connectFailed')));
        } catch {
            setError(t('agentDetail.workIq.connectFailed'));
        }
        setBusy(false);
    };

    const disconnect = async () => {
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(apiUrl('/agent-365/work-iq'), { method: 'DELETE' });
            if (!res.ok) setError(apiErrorMessage(await res.json().catch(() => null), t('agentDetail.workIq.disconnectFailed')));
        } catch {
            setError(t('agentDetail.workIq.disconnectFailed'));
        }
        setBusy(false);
        await mutate();
    };

    return (
        <section className="space-y-compact border-t border-border-subtle pt-default" data-testid="work-iq">
            <Heading level={3}>{t('agentDetail.workIq.heading')}</Heading>
            <p className="text-sm text-content-muted">{t('agentDetail.workIq.intro')}</p>

            {isOutcome(outcome) && (
                <InlineNotice
                    variant={outcome === 'connected' ? 'success' : 'warning'}
                    data-testid="work-iq-outcome"
                >
                    {t(`agentDetail.workIq.outcome.${outcome}`)}
                </InlineNotice>
            )}

            {data.staged ? (
                <p className="text-sm" data-testid="work-iq-staged">
                    {t('agentDetail.workIq.staged', { at: formatDateTime(data.staged.expiresAt) })}
                </p>
            ) : (
                <p className="text-sm text-content-muted" data-testid="work-iq-none">
                    {t('agentDetail.workIq.none')}
                </p>
            )}

            {error && (
                <InlineNotice variant="error" data-testid="work-iq-error">
                    {error}
                </InlineNotice>
            )}

            {data.mayConnect && (
                <div className="flex flex-wrap gap-compact">
                    <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        loading={busy}
                        onClick={() => void connect()}
                        data-testid="work-iq-connect"
                    >
                        {data.staged ? t('agentDetail.workIq.reconnect') : t('agentDetail.workIq.connect')}
                    </Button>
                    {data.staged && (
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() => void disconnect()}
                            data-testid="work-iq-disconnect"
                        >
                            {t('agentDetail.workIq.disconnect')}
                        </Button>
                    )}
                </div>
            )}
        </section>
    );
}
