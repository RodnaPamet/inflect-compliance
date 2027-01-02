'use client';

/** What a document in another currency comes to in euro, by its own rate: the figures printed beside it and declared. */
import { Heading } from '@/components/ui/typography';
import { euroTotals } from '@/lib/erp/invoices-ui';
import type { SaleLine } from '@/lib/erp/pricing';
import { useErpT } from '../_shared/use-erp-ui';
import { InvoiceTotals } from './InvoiceTotals';

export function EuroTotals({ id, lines, currency, eurRate }: {
    id: string;
    lines: readonly Pick<SaleLine, 'netMinor' | 'vatRateBp'>[];
    currency: string;
    eurRate: string | null;
}) {
    const t = useErpT();
    const sale = euroTotals(lines, currency, eurRate);
    if (!sale) return null;
    return (
        <section className="space-y-compact border-t border-border-subtle pt-2" aria-labelledby={`${id}-title`}>
            <Heading level={3} id={`${id}-title`}>{t('erp.bills.review.inEuro')}</Heading>
            <InvoiceTotals id={id} sale={sale} currency="EUR" />
        </section>
    );
}
