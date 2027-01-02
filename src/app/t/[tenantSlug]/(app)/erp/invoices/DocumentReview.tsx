'use client';

/** An invoice or a note as it is about to be issued: who, when, what and how much, read once more before a number is taken. */
import type { ReactNode } from 'react';
import { useLocale } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { groundTextOn } from '@/lib/erp/ground-text';
import { decimalShown, invoiceMoney } from '@/lib/erp/invoices-ui';
import { priceSale, type SaleLine } from '@/lib/erp/pricing';
import { Facts } from '../_shared/RecordSheet';
import { useErpT } from '../_shared/use-erp-ui';
import { EuroTotals } from './EuroTotals';
import { InvoiceTotals } from './InvoiceTotals';

export function DocumentReview({ id, notice, facts, lines, issueDay, currency, eurRate = null }: {
    id: string;
    notice: string;
    facts: ReadonlyArray<readonly [label: string, value: ReactNode]>;
    lines: readonly SaleLine[];
    /** The words for charging no VAT are those of the day the document is issued. */
    issueDay: string;
    currency: string;
    /** The units of that currency per euro, where it is neither euro nor lev. */
    eurRate?: string | null;
}) {
    const t = useErpT();
    const locale = useLocale();
    const language = locale.startsWith('bg') ? 'bg' : 'en';
    return (
        <div className="space-y-default" id={id}>
            <InlineNotice variant="warning">{notice}</InlineNotice>
            <Facts rows={facts} />
            <section className="space-y-compact" aria-labelledby={`${id}-lines`}>
                <Heading level={3} id={`${id}-lines`}>{t('erp.invoices.form.linesTitle')}</Heading>
                <ol className="space-y-compact">
                    {lines.map((l, i) => (
                        <ShadedRow as="li" key={i} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm">
                            <div className="min-w-0 space-y-tight">
                                <p className="break-words text-content-default">{l.label}</p>
                                <p className="text-content-muted">
                                    {t('erp.invoices.lineSum', {
                                        quantity: decimalShown(l.quantity ?? '1', locale), unit: l.unit ?? '', price: decimalShown(l.unitPrice ?? '', locale), currency,
                                    })}
                                </p>
                                {l.ground && <p className="break-words text-content-muted">{groundTextOn(l.ground, issueDay)[language]}</p>}
                            </div>
                            <p className="tabular-nums text-content-default">{invoiceMoney(l.netMinor, currency, locale)}</p>
                        </ShadedRow>
                    ))}
                </ol>
            </section>
            <InvoiceTotals id={`${id}-totals`} sale={priceSale(lines)} currency={currency} />
            <EuroTotals id={`${id}-euro`} lines={lines} currency={currency} eurRate={eurRate} />
        </div>
    );
}
