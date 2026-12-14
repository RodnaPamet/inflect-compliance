'use client';

/**
 * A deal's quotes, on the deal sheet (Inflect Business P06.3c): each quote's
 * reference, its newest revision's status as it stands today and its gross
 * total, opening on the quote page; and, for somebody who may work an open
 * deal, the way to write a new quote, which then opens on its own page.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCrmHref, useCrmT } from '../_shared/use-crm-ui';
import { QuoteTermsModal } from '../quotes/QuoteTermsModal';
import { formatQuoteMoney, QUOTE_STATUS_VARIANT, type QuoteViewWire } from '../quotes/quote-ui';
import type { CrmDealRow } from './deal-ui';

export function DealQuotes({ deal }: { deal: CrmDealRow }) {
    const t = useCrmT();
    const href = useCrmHref();
    const locale = useLocale();
    const push = useGuardedPush();
    const [writing, setWriting] = useState(false);
    const { data, error } = useTenantSWR<{ quotes: QuoteViewWire[]; nextCursor: string | null }>(
        `/crm/quotes?dealId=${encodeURIComponent(deal.id)}&limit=50`,
    );
    const mayWrite = deal.canWork && deal.stageKind === 'OPEN';

    return (
        <section aria-labelledby="crm-deal-quotes-title" className="space-y-default" id="crm-deal-quotes">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Heading level={3} id="crm-deal-quotes-title">
                    {t('crm.quotes.listTitle')}
                </Heading>
                {mayWrite && (
                    <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => setWriting(true)} id="crm-deal-quote-new">
                        {t('crm.quotes.newTrigger')}
                    </Button>
                )}
            </div>
            {error && !data && <p className="text-sm text-content-error">{t('crm.quotes.listFailed')}</p>}
            {data && data.quotes.length === 0 && <p className="text-sm text-content-muted">{t('crm.quotes.listEmpty')}</p>}
            {data && data.quotes.length > 0 && (
                <ol className="space-y-compact" id="crm-deal-quote-list">
                    {data.quotes.map((q) => (
                        <ShadedRow as="li" key={q.id} className="flex flex-wrap items-center justify-between gap-compact text-sm">
                            <span className="flex flex-wrap items-center gap-compact">
                                <Link href={href(`crm/quotes/${q.id}`)} className="font-medium text-content-info hover:underline" id={`crm-deal-quote-${q.id}`}>
                                    {q.reference}
                                </Link>
                                {q.latest && (
                                    <StatusBadge variant={QUOTE_STATUS_VARIANT[q.latest.effectiveStatus]} size="sm">
                                        {t(`crm.quotes.status.${q.latest.effectiveStatus}`)}
                                    </StatusBadge>
                                )}
                                {q.latest && <span className="text-xs text-content-muted">{t('crm.quotes.revisionLabel', { number: q.latest.revisionNumber })}</span>}
                            </span>
                            {q.latest && <span className="font-medium tabular-nums">{formatQuoteMoney(q.latest.gross, q.currency, locale)}</span>}
                        </ShadedRow>
                    ))}
                </ol>
            )}
            {mayWrite && (
                <QuoteTermsModal
                    target={{
                        kind: 'create',
                        deal: { id: deal.id, title: deal.title, accountId: deal.accountId, accountName: deal.accountName, currency: deal.currency },
                    }}
                    open={writing}
                    onClose={() => setWriting(false)}
                    onDone={(quoteId) => {
                        setWriting(false);
                        push(href(`crm/quotes/${quoteId}`));
                    }}
                />
            )}
        </section>
    );
}
