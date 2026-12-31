'use client';

/** What a valuation compared and with what choices (Infleqt Audit 7c). Folded, because it is read once; the Excel file has it whole. */
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { TextLink } from '@/components/ui/text-link';
import type { RunView } from '@/app-layer/usecases/audit-inventory-runs';

import { datasetHref } from '../../../datasets/_components/dataset-ui';
import { useValuationWords } from '../_components/valuation-ui';

export function HowMade({ tenantSlug, run }: { tenantSlug: string; run: RunView }) {
    const words = useValuationWords();
    const { t, day, decimal, number, amount } = words;
    const { list, sources, parameters: { groups, selling, purchases, smallest } } = run;
    const called = ({ datasetId, label, deleted, currency }: { datasetId: string; label: string; deleted: boolean; currency: string | null }) => (
        <>
            {deleted ? t('result.deleted', { label }) : <TextLink href={datasetHref(tenantSlug, datasetId)}>{label}</TextLink>}
            {currency && `, ${currency}`}
        </>
    );
    const percent = (value: string) => `${decimal(value)}%`;
    const vat = (rate: string | null) => (rate === null ? t('how.noVat') : t('how.vatOff', { percent: decimal(rate) }));
    const price = sources.find(({ role }) => role === 'PRICE' || role === 'SALES');
    const cost = sources.find(({ role }) => role === 'PURCHASES');
    const facts: Array<{ label: string; value: React.ReactNode }> = [
        { label: t('result.list'), value: <>{called(list)}, {day(list.day)}</> },
        { label: t('how.groups'), value: groups === null ? t('how.all') : groups.map(words.group).join(', ') },
        ...(selling && price
            ? [
                  { label: t('how.selling'), value: called(price) },
                  { label: t('how.sellingVat'), value: vat(selling.vatRate) },
                  ...(selling.from === 'PRICE_LIST'
                      ? [
                            { label: t('how.priceListDay'), value: day(price.day) },
                            { label: t('how.discount'), value: percent(selling.discount) },
                            { label: t('how.later'), value: t(selling.later.used ? 'how.laterUsed' : 'how.laterMarked', { days: number(selling.later.days) }) },
                        ]
                      : [
                            { label: t('how.days'), value: t('how.fromTo', { from: day(selling.firstDay), to: day(selling.lastDay) }) },
                            { label: t('how.smallestShare'), value: percent(selling.smallestShare) },
                        ]),
                  { label: t('how.sellingCost'), value: percent(selling.sellingCost) },
                  { label: t('how.completionCost'), value: percent(selling.completionCost) },
              ]
            : []),
        ...(purchases && cost
            ? [
                  { label: t('how.purchases'), value: called(cost) },
                  { label: t('how.purchaseVat'), value: vat(purchases.vatRate) },
              ]
            : []),
        { label: t('how.smallest'), value: t('how.smallestBoth', { amount: amount(smallest.amount, list.currency), percent: decimal(smallest.percent) }) },
        { label: t('how.hash'), value: <span className="font-mono text-xs">{list.contentHash}</span> },
    ];
    return (
        <Accordion type="single" collapsible className="rounded-lg border border-border-subtle px-4" id="valuation-how">
            <AccordionItem value="how" density="compact">
                <AccordionTrigger size="sm" className="min-h-11" id="valuation-how-open">
                    <span className="text-left">{t('how.title')}</span>
                </AccordionTrigger>
                <AccordionContent size="sm">
                    <dl className="grid grid-cols-1 gap-default pt-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
                        {facts.map(({ label, value }, i) => (
                            <div key={i} className="min-w-0">
                                <dt className="text-xs text-content-muted">{label}</dt>
                                <dd className="text-content-default wrap-anywhere">{value}</dd>
                            </div>
                        ))}
                    </dl>
                </AccordionContent>
            </AccordionItem>
        </Accordion>
    );
}
