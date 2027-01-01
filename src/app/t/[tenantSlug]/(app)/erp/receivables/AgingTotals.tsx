'use client';

/** What is owed in each currency, by how late it is. Currencies are never added together; what is disputed stands apart from the ages. */
import { useLocale } from 'next-intl';
import { Card } from '@/components/ui/card';
import { bankAmountText } from '@/lib/erp/bank-ui';
import type { CollectionWire } from '@/lib/erp/collection-ui';
import { Fact } from '../filings/saft/fields';
import { useErpT } from '../_shared/use-erp-ui';

const BUCKETS = ['NOT_DUE', 'DAYS_1_30', 'DAYS_31_60', 'DAYS_61_90', 'OVER_90'] as const;

export function AgingTotals({ totals }: { totals: CollectionWire['totals'] }) {
    const t = useErpT();
    const locale = useLocale();
    if (totals.length === 0) return null;
    return (
        <div className="space-y-default">
            {totals.map(({ currency, buckets, disputed, total }) => {
                const text = (value: string) => <span className="tabular-nums">{bankAmountText(value, currency, locale)}</span>;
                return (
                    <Card key={currency} id={`erp-receivables-totals-${currency}`}>
                        <dl className="grid grid-cols-2 gap-default md:grid-cols-4 xl:grid-cols-8" aria-label={t('erp.receivables.totals.label', { currency })}>
                            <Fact label={t('erp.receivables.totals.total', { currency })} value={<strong>{text(total)}</strong>} />
                            {BUCKETS.map((b) => (
                                <Fact key={b} label={t(`erp.receivables.band.${b}`)} value={text(buckets[b])} />
                            ))}
                            <Fact label={t('erp.receivables.totals.disputed')} value={text(disputed)} />
                            <Fact label={t('erp.receivables.totals.credit')} value={text(buckets.UNAPPLIED_CREDIT)} />
                        </dl>
                    </Card>
                );
            })}
        </div>
    );
}
