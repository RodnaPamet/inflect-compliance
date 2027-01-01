'use client';

/** The sums of an invoice or a note: per VAT rate, then in full. */
import { useLocale } from 'next-intl';
import { invoiceMoney, percentShown } from '@/lib/erp/invoices-ui';
import type { PricedSale } from '@/lib/erp/pricing';
import { useErpT } from '../_shared/use-erp-ui';

export function InvoiceTotals({ id, sale, currency }: { id: string; sale: PricedSale; currency: string }) {
    const t = useErpT();
    const locale = useLocale();
    const money = (minor: number) => invoiceMoney(minor, currency, locale);
    const rows: Array<readonly [label: string, amount: number]> = [
        ...sale.byRate.flatMap((r) => {
            const rate = percentShown(r.vatRateBp, locale);
            return r.vatRateBp === 0
                ? [[t('erp.invoices.totals.netNoVat'), r.netMinor] as const]
                : [[t('erp.invoices.totals.net', { rate }), r.netMinor] as const, [t('erp.invoices.totals.vat', { rate }), r.vatMinor] as const];
        }),
    ];
    return (
        <dl className="space-y-tight text-sm" id={id}>
            {rows.map(([label, amount]) => (
                <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-4">
                    <dt className="text-content-muted">{label}</dt>
                    <dd className="tabular-nums text-content-default">{money(amount)}</dd>
                </div>
            ))}
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-t border-border-subtle pt-2">
                <dt className="font-medium text-content-emphasis">{t('erp.invoices.totals.gross')}</dt>
                <dd className="font-medium tabular-nums text-content-emphasis" id={`${id}-gross`}>{money(sale.grossMinor)}</dd>
            </div>
        </dl>
    );
}
