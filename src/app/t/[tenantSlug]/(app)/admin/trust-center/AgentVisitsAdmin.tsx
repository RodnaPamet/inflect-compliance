'use client';

/**
 * Signed-agent visits to the public trust center, by operator
 * (web-bot-auth 3.5).
 *
 * An operator's address is plain text, never a link: it was published by
 * whoever signed the request, and this page does not vouch for it.
 */
import { useTranslations } from 'next-intl';

import type { AgentVisitSummary } from '@/app-layer/usecases/trust-center';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';

export function AgentVisitsAdmin({ summary }: { summary: AgentVisitSummary }) {
    const t = useTranslations('admin.trustCenter.agentVisits');
    const { days, totalVisits, operators, moreOperators, otherVisits } = summary;

    return (
        <section className="space-y-default" id="trust-agent-visits">
            <Heading level={2}>{t('title')}</Heading>
            <p className="text-sm text-content-muted">{t('intro')}</p>

            {totalVisits === 0 ? (
                <p className="text-sm text-content-muted" id="trust-agent-visits-empty">{t('empty', { days })}</p>
            ) : (
                <>
                    <p className="text-sm font-medium text-content-default" id="trust-agent-visits-total">
                        {t('total', { count: totalVisits, days })}
                    </p>
                    <ul className="space-y-tight" id="trust-agent-visits-list">
                        {operators.map((o) => (
                            <VisitRow key={o.origin} label={o.origin} visits={t('visits', { count: o.visits })} />
                        ))}
                        {otherVisits > 0 && <VisitRow label={t('other')} visits={t('visits', { count: otherVisits })} />}
                    </ul>
                    <p className="text-xs text-content-muted">
                        {moreOperators > 0 && <>{t('more', { count: moreOperators })} </>}
                        {t('addressNote')}
                    </p>
                </>
            )}
        </section>
    );
}

function VisitRow({ label, visits }: { label: string; visits: string }) {
    return (
        <ShadedRow as="li" padding="none" className="flex flex-wrap items-center justify-between gap-x-default gap-y-tight px-3 py-2">
            <span className="min-w-0 text-sm text-content-default [overflow-wrap:anywhere]">{label}</span>
            <span className="text-sm tabular-nums text-content-muted">{visits}</span>
        </ShadedRow>
    );
}
