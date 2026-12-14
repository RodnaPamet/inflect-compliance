'use client';

/**
 * The lines of one quote revision, as the server priced and stored them
 * (Inflect Business P06.3c): what each line is, its quantity and unit, its
 * price, discount and tax rate, and its net, tax and gross amounts. Every
 * figure is the stored one, never recomputed here.
 */
import { useMemo } from 'react';
import { useLocale } from 'next-intl';
import { DataTable, createColumns } from '@/components/ui/table';
import { useCrmT } from '../_shared/use-crm-ui';
import { formatQuoteMoney, type QuoteDetailWire } from './quote-ui';

type LineRow = QuoteDetailWire['current']['lines'][number];

export function QuoteLinesTable({ lines, currency }: { lines: readonly LineRow[]; currency: string }) {
    const t = useCrmT();
    const locale = useLocale();
    const columns = useMemo(
        () =>
            createColumns<LineRow>([
                {
                    id: 'line',
                    header: t('crm.quotes.field.lineLabel'),
                    accessorFn: (r) => r.lineLabel,
                    cell: ({ row }) => (
                        <div className="min-w-0">
                            <p className="font-medium text-content-default">{row.original.lineLabel}</p>
                            {!row.original.productId && <p className="text-xs text-content-muted">{t('crm.quotes.lines.ownLine')}</p>}
                        </div>
                    ),
                },
                {
                    id: 'quantity',
                    header: t('crm.quotes.field.quantity'),
                    accessorFn: (r) => r.quantity,
                    cell: ({ row }) => (
                        <span className="tabular-nums">
                            {row.original.quantity} {row.original.unitLabel}
                        </span>
                    ),
                },
                {
                    id: 'unitPrice',
                    header: t('crm.quotes.lines.unitPrice'),
                    accessorFn: (r) => r.unitPrice,
                    cell: ({ row }) => <span className="tabular-nums">{formatQuoteMoney(row.original.unitPrice, currency, locale)}</span>,
                },
                {
                    id: 'discount',
                    header: t('crm.quotes.lines.discount'),
                    accessorFn: (r) => r.discountBp,
                    cell: ({ row }) => <span className="tabular-nums">{row.original.discountBp > 0 ? `${row.original.discountPercent}%` : '—'}</span>,
                },
                {
                    id: 'taxRate',
                    header: t('crm.quotes.lines.taxRate'),
                    accessorFn: (r) => r.taxRateBp,
                    cell: ({ row }) => <span className="tabular-nums">{row.original.taxRatePercent}%</span>,
                },
                {
                    id: 'net',
                    header: t('crm.quotes.total.net'),
                    accessorFn: (r) => r.netMinor,
                    cell: ({ row }) => <span className="tabular-nums">{formatQuoteMoney(row.original.net, currency, locale)}</span>,
                },
                {
                    id: 'tax',
                    header: t('crm.quotes.total.tax'),
                    accessorFn: (r) => r.taxMinor,
                    cell: ({ row }) => <span className="tabular-nums">{formatQuoteMoney(row.original.tax, currency, locale)}</span>,
                },
                {
                    id: 'gross',
                    header: t('crm.quotes.total.gross'),
                    accessorFn: (r) => r.grossMinor,
                    cell: ({ row }) => <span className="font-medium tabular-nums">{formatQuoteMoney(row.original.gross, currency, locale)}</span>,
                },
            ]),
        [t, currency, locale],
    );
    return (
        <DataTable<LineRow>
            data={[...lines]}
            columns={columns}
            getRowId={(r) => String(r.position)}
            data-testid="crm-quote-lines-table"
        />
    );
}
