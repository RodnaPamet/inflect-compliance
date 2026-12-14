'use client';

/**
 * The pipeline's three totals (Inflect Business P04.3): every deal on screen,
 * the open pipeline and what was won, each counted and summed per currency
 * and never converted (no exchange-rate policy is approved), EUR first. They
 * come from the pipeline report for exactly the filters the board and the
 * list show, so a total is the sum of the deals the person can open.
 */
import { Heading } from '@/components/ui/typography';
import { useLocale } from 'next-intl';
import { Card } from '@/components/ui/card';
import { useCrmT } from '../_shared/use-crm-ui';
import { formatDealAmount, inReportingOrder, type CrmMoneyTotalRow, type CrmPipelineSummaryRow } from './deal-ui';

const TILES = [
    { key: 'all', id: 'crm-deals-total-all' },
    { key: 'open', id: 'crm-deals-total-open' },
    { key: 'won', id: 'crm-deals-total-won' },
] as const;

export function MoneyTotals({ totals, empty, idPrefix }: { totals: readonly CrmMoneyTotalRow[]; empty: string; idPrefix: string }) {
    const t = useCrmT();
    const locale = useLocale();
    if (totals.length === 0) return <span className="text-content-muted">{empty}</span>;
    return (
        <ul className="space-y-tight">
            {inReportingOrder(totals).map((x) => (
                <li key={x.currency} id={`${idPrefix}-${x.currency}`} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-semibold tabular-nums text-content-emphasis">{formatDealAmount(x.sum, x.currency, locale)}</span>
                    <span className="text-xs text-content-muted">{t('crm.deals.dealCount', { count: x.count })}</span>
                </li>
            ))}
        </ul>
    );
}

export function PipelineTotals({ summary, updating }: { summary: CrmPipelineSummaryRow; updating: boolean }) {
    const t = useCrmT();
    return (
        <section aria-label={t('crm.deals.totals.label')} aria-busy={updating || undefined} className="grid grid-cols-1 gap-default md:grid-cols-3">
            {TILES.map((tile) => (
                <Card key={tile.key} density="compact" id={tile.id}>
                    <Heading level={3} as="h2" tone="muted">
                        {t(`crm.deals.totals.${tile.key}`)}
                    </Heading>
                    <div className="mt-2 text-sm">
                        <MoneyTotals totals={summary.totals[tile.key]} empty={t('crm.deals.totals.none')} idPrefix={tile.id} />
                    </div>
                </Card>
            ))}
        </section>
    );
}
