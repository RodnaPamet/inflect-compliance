'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantHref } from '@/lib/tenant-context-provider';
import type { SpendingFindingFact } from '@/lib/agentic/spending-authority-evidence';

export interface SpendingEnvelopeRow {
    agentId: string;
    agentName: string;
    rail: string;
    status: string;
    reviewedAt: string | null;
    unreviewed: boolean;
    openFindings: number;
}

export interface SpendingFindingRow {
    id: string;
    agentName: string;
    about: SpendingFindingFact['about'];
    rail: string | null;
    raisedAt: string;
}

/**
 * The rows of report 7: each declared limit by agent and rail, with its last
 * review and what is open, then the open findings themselves. The rails and the
 * suspended status are the agent page's own words.
 */
export function SpendingAuthorityRows({
    envelopes,
    findings,
}: {
    envelopes: SpendingEnvelopeRow[];
    findings: SpendingFindingRow[];
}) {
    const t = useTranslations('agents');
    const tSpending = useTranslations('admin.agentDetail.spending');
    const tenantHref = useTenantHref();

    return (
        <>
            <ul className="space-y-tight text-sm" data-testid="reports-spending-envelopes">
                {envelopes.map((e) => (
                    <li key={`${e.agentId}:${e.rail}`} data-testid={`spending-${e.agentId}-${e.rail}`}>
                        <Link className="underline" href={tenantHref(`/agents/${e.agentId}`)}>
                            {e.agentName}
                        </Link>
                        {' — '}
                        {tSpending(`rail.${e.rail}`)}
                        {' — '}
                        {e.unreviewed || e.reviewedAt === null ? (
                            <span className="text-content-warning">{t('reports.spendingAwaitingReview')}</span>
                        ) : (
                            t('reports.spendingReviewed', { at: formatDateTime(e.reviewedAt) })
                        )}
                        {e.status === 'SUSPENDED_REQUESTED' && (
                            <>
                                {' — '}
                                <span className="text-content-warning">{tSpending(`status.${e.status}`)}</span>
                            </>
                        )}
                        {' — '}
                        <span className={e.openFindings > 0 ? 'text-content-error' : 'text-content-muted'}>
                            {t('reports.spendingOpenFindings', { count: e.openFindings })}
                        </span>
                    </li>
                ))}
            </ul>
            {findings.length > 0 && (
                <ul className="space-y-tight text-sm" data-testid="reports-spending-findings">
                    {findings.map((f) => (
                        <li key={f.id}>
                            <Link className="underline" href={tenantHref(`/findings?finding=${encodeURIComponent(f.id)}`)}>
                                {t(`reports.spendingFinding.${f.about}`, { agent: f.agentName })}
                            </Link>
                            {f.rail !== null && ` — ${tSpending(`rail.${f.rail}`)}`}
                            {' — '}
                            {formatDateTime(f.raisedAt)}
                        </li>
                    ))}
                </ul>
            )}
        </>
    );
}
