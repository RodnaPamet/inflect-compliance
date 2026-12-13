'use client';

/**
 * Reading a Work IQ server's tools with your own Microsoft sign-in (Agent 365
 * Step 5b2). Work IQ answers only a person's token, so its tool list is read
 * by the reviewer signing in; the server keeps only the definitions, for 15
 * minutes, and the list above is pinned from them.
 *
 * Shown for a Work IQ server only. It says how the last sign-in ended (from
 * the callback's `?workiqtools=`), offers the sign-in when no list is on hand,
 * and, when one is, when it was read and until when it can be approved from.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { leaveForMicrosoft } from '../[agentId]/tabs/leave-for-microsoft';

/** The outcomes worded here; anything else reads as a failed sign-in. */
const KNOWN_OUTCOMES = new Set([
    'tools_read',
    'flow_invalid',
    'declined',
    'not_available',
    'not_a_work_iq_server',
    'consent_required',
    'exchange_failed',
    'not_your_account',
    'no_directory_match',
    'server_unreachable',
]);

export function WorkIqToolReviewPanel({
    connectionId,
    outcome,
    needsSignIn,
    toolList,
}: {
    connectionId: string;
    /** How the last sign-in ended, when the page was returned to from it. */
    outcome?: string;
    /** No list read in the last 15 minutes. */
    needsSignIn: boolean;
    /** The list on hand: when it was read and until when it may be pinned from. */
    toolList: { readAt: string; expiresAt: string } | null;
}) {
    const t = useTranslations('agents');
    const apiUrl = useTenantApiUrl();
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);

    const signIn = async () => {
        setBusy(true);
        setFailed(null);
        try {
            const res = await fetch(
                apiUrl(`/admin/agents/external-tools/work-iq-review?connectionId=${encodeURIComponent(connectionId)}`),
                { method: 'POST' },
            );
            const data = await res.json().catch(() => null);
            if (!res.ok || typeof data?.authorizeUrl !== 'string') {
                setFailed(data?.error?.message ?? t('externalTools.workIq.startFailed'));
                return;
            }
            leaveForMicrosoft(data.authorizeUrl);
        } catch {
            setFailed(t('externalTools.workIq.startFailed'));
        } finally {
            setBusy(false);
        }
    };

    const outcomeKey = outcome ? (KNOWN_OUTCOMES.has(outcome) ? outcome : 'exchange_failed') : null;

    return (
        <div className="space-y-default" id="work-iq-tool-review">
            {outcomeKey && (
                <InlineNotice
                    variant={outcomeKey === 'tools_read' ? 'success' : 'warning'}
                    data-testid="work-iq-tool-review-outcome"
                >
                    {t(`externalTools.workIq.outcome.${outcomeKey}`)}
                </InlineNotice>
            )}
            {needsSignIn ? (
                <p className="text-sm text-content-muted">{t('externalTools.workIq.signInExplain')}</p>
            ) : (
                toolList && (
                    <p className="text-sm text-content-muted" data-testid="work-iq-tool-list-read">
                        {t('externalTools.workIq.readAt', {
                            readAt: formatDateTime(toolList.readAt),
                            expiresAt: formatDateTime(toolList.expiresAt),
                        })}
                    </p>
                )
            )}
            <div className="flex flex-wrap items-center gap-default">
                <Button variant="secondary" onClick={() => void signIn()} disabled={busy}>
                    {needsSignIn ? t('externalTools.workIq.signIn') : t('externalTools.workIq.readAgain')}
                </Button>
            </div>
            {failed && <p className="text-sm text-content-error">{failed}</p>}
        </div>
    );
}
