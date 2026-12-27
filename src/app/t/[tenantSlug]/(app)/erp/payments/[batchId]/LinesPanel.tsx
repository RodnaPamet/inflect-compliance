'use client';

/**
 * The payments of one batch (Inflect Business P21.4): who is paid, for what,
 * how much, what became of it and what it waits for. A row opens the payment.
 * A salary batch comes without its lines for a reader who may not read
 * payroll; the panel says so, with the count and the total alone.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { createColumns, DataTable } from '@/components/ui/table';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import { accountTailText, fileClosed, lineNextStep, PAYMENT_LINE_STATE_VARIANT, type PaymentBatchLineWire, type PaymentBatchWire } from '@/lib/erp/payment-ui';

export function LinesPanel({ batch, onOpen }: { batch: PaymentBatchWire; onOpen: (lineId: string) => void }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const byFile = batch.dispatch?.channel !== 'PROVIDER';
    const closed = fileClosed(batch);
    const { currency } = batch;
    const columns = useMemo(
        () =>
            createColumns<PaymentBatchLineWire>([
                {
                    id: 'payee',
                    header: t('erp.payments.batch.colPayee'),
                    accessorFn: (r) => r.payee.name ?? '',
                    cell: ({ row }) => (
                        <button
                            type="button"
                            className="min-h-6 max-w-xs whitespace-normal break-words text-left text-content-emphasis hover:underline"
                            data-testid={`erp-payment-line-${row.original.position}`}
                            onClick={(e) => {
                                e.stopPropagation();
                                onOpen(row.original.id);
                            }}
                        >
                            {row.original.payee.name ?? '—'}
                        </button>
                    ),
                },
                {
                    id: 'amount',
                    header: t('erp.payments.batch.colAmount'),
                    accessorFn: (r) => r.amount,
                    enableSorting: false,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{bankAmountText(row.original.amount, currency, locale)}</span>,
                },
                {
                    id: 'state',
                    header: t('erp.payments.colStatus'),
                    accessorFn: (r) => r.state,
                    cell: ({ row }) => (
                        <StatusBadge variant={PAYMENT_LINE_STATE_VARIANT[row.original.state]} size="sm">
                            {t(`erp.payments.lineState.${row.original.state}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'next',
                    header: t('erp.payments.batch.colNext'),
                    enableSorting: false,
                    cell: ({ row }) => {
                        const next = lineNextStep(row.original, byFile, closed);
                        return <span className="line-clamp-2 max-w-xs whitespace-normal text-content-muted">{next ? t(`erp.payments.lineNextShort.${next}`) : '—'}</span>;
                    },
                },
                {
                    id: 'account',
                    header: t('erp.payments.batch.colPayeeAccount'),
                    enableSorting: false,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-muted">{accountTailText(row.original.payee.accountTail) ?? '—'}</span>,
                },
                {
                    id: 'document',
                    header: t('erp.payments.batch.colDocument'),
                    accessorFn: (r) => r.itemLabel ?? '',
                    cell: ({ row }) => <span className="line-clamp-2 max-w-xs whitespace-normal break-words">{row.original.itemLabel ?? t('erp.payments.noDocument')}</span>,
                },
            ]),
        [t, locale, currency, byFile, closed, onOpen],
    );
    if (batch.lines === null)
        return (
            <InlineNotice variant="info" id="erp-payment-lines-withheld">
                {t('erp.payments.batch.withheld', { count: batch.lineCount, total: batch.total === null ? t('erp.paymentMaster.amounts.withheld') : bankAmountText(batch.total, currency, locale) })}
            </InlineNotice>
        );
    return (
        <DataTable
            data={batch.lines}
            columns={columns}
            getRowId={(r) => r.id}
            selectionEnabled={false}
            onRowClick={(row) => onOpen(row.original.id)}
            resourceName={(plural) => t(plural ? 'erp.payments.batch.linePlural' : 'erp.payments.batch.lineSingular')}
            data-testid="erp-payment-lines-table"
        />
    );
}
