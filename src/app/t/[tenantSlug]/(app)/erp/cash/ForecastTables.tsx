'use client';

/**
 * The two tables of the cash forecast (Inflect Business P21): what each bank
 * account and cash box holds, and the days ahead. The balance column says so
 * when the forecast could not read everything.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-ui';
import { isBelowZero, isZeroText, type CashForecastDay, type CashForecastHolding } from '@/lib/erp/cash-ui';
import { useTenantHref } from '@/lib/tenant-context-provider';

const MONEY = 'whitespace-nowrap tabular-nums';

export function ForecastHoldingsTable({ rows, currency, whole }: { rows: CashForecastHolding[]; currency: string; whole: boolean }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const href = useTenantHref();
    const columns = useMemo(
        () =>
            createColumns<CashForecastHolding>([
                {
                    id: 'holding',
                    header: t('erp.cash.forecast.colHolding'),
                    accessorFn: (r) => r.label,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            {row.original.kind === 'CASH_BOX' ? (
                                <Link href={href(`/erp/cash/boxes?cashBox=${row.original.id}`)} prefetch={false} className="whitespace-normal break-words text-content-emphasis underline">
                                    {row.original.label}
                                </Link>
                            ) : (
                                <span className="whitespace-normal break-words text-content-default">{row.original.label}</span>
                            )}
                            <span className="text-xs text-content-muted">
                                {t(`erp.cash.forecast.holdingKind.${row.original.kind}`)}
                                {!row.original.open && ` · ${t('erp.cash.forecast.closed')}`}
                            </span>
                        </span>
                    ),
                },
                {
                    id: 'actual',
                    header: t('erp.cash.forecast.actual'),
                    accessorFn: (r) => r.actual,
                    enableSorting: false,
                    cell: ({ row }) => <span className={MONEY}>{bankAmountText(row.original.actual, currency, locale)}</span>,
                },
                {
                    id: 'statement',
                    header: t('erp.cash.forecast.colStatement'),
                    accessorFn: (r) => r.statement?.closing ?? '',
                    enableSorting: false,
                    cell: ({ row }) => {
                        const { statement, kind } = row.original;
                        if (kind === 'CASH_BOX') return <span className="text-content-muted">—</span>;
                        if (!statement) return <span className="text-content-muted">{t('erp.cash.forecast.noStatement')}</span>;
                        return (
                            <span className="flex flex-col">
                                <span className={MONEY}>{bankAmountText(statement.closing, currency, locale)}</span>
                                <span className="whitespace-nowrap text-xs text-content-muted">{t('erp.cash.forecast.statementDay', { day: formatDate(statement.day) })}</span>
                            </span>
                        );
                    },
                },
                {
                    id: 'reserved',
                    header: t('erp.cash.forecast.reserved'),
                    accessorFn: (r) => r.reserved,
                    enableSorting: false,
                    cell: ({ row }) => <span className={MONEY}>{bankAmountText(row.original.reserved, currency, locale)}</span>,
                },
                {
                    id: 'available',
                    header: t(whole ? 'erp.cash.forecast.available' : 'erp.cash.forecast.availableNotWhole'),
                    accessorFn: (r) => r.available,
                    enableSorting: false,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-tight">
                            <span className={`${MONEY} font-medium text-content-emphasis`}>{bankAmountText(row.original.available, currency, locale)}</span>
                            {isBelowZero(row.original.available) && (
                                <StatusBadge variant="error" size="sm">
                                    {t('erp.cash.forecast.belowZero')}
                                </StatusBadge>
                            )}
                        </span>
                    ),
                },
            ]),
        [t, locale, currency, whole, href],
    );
    return (
        <DataTable
            data={rows}
            columns={columns}
            getRowId={(r) => r.id}
            selectionEnabled={false}
            resourceName={(plural) => t(plural ? 'erp.cash.forecast.holdingPlural' : 'erp.cash.forecast.holdingSingular')}
            data-testid={`erp-cash-holdings-${currency}-table`}
        />
    );
}

export function ForecastDaysTable({ rows, currency, whole }: { rows: CashForecastDay[]; currency: string; whole: boolean }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const columns = useMemo(() => {
        /** What does not move is a dash, so the days that do stand out. */
        const moved = (text: string) => <span className={isZeroText(text) ? 'text-content-muted' : MONEY}>{isZeroText(text) ? '—' : bankAmountText(text, currency, locale)}</span>;
        return createColumns<CashForecastDay>([
            {
                id: 'day',
                header: t('erp.cash.forecast.colDay'),
                accessorFn: (r) => r.day,
                enableSorting: false,
                cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.day)}</span>,
            },
            { id: 'reservedOut', header: t('erp.cash.forecast.colReservedOut'), accessorFn: (r) => r.reservedOut, enableSorting: false, cell: ({ row }) => moved(row.original.reservedOut) },
            { id: 'forecastIn', header: t('erp.cash.forecast.colIn'), accessorFn: (r) => r.forecastIn, enableSorting: false, cell: ({ row }) => moved(row.original.forecastIn) },
            { id: 'forecastOut', header: t('erp.cash.forecast.colOut'), accessorFn: (r) => r.forecastOut, enableSorting: false, cell: ({ row }) => moved(row.original.forecastOut) },
            {
                id: 'running',
                header: t(whole ? 'erp.cash.forecast.colRunning' : 'erp.cash.forecast.colRunningNotWhole'),
                accessorFn: (r) => r.running,
                enableSorting: false,
                cell: ({ row }) => (
                    <span className="flex flex-wrap items-center gap-tight">
                        <span className={`${MONEY} font-medium text-content-emphasis`}>{bankAmountText(row.original.running, currency, locale)}</span>
                        {isBelowZero(row.original.running) && (
                            <StatusBadge variant="error" size="sm">
                                {t('erp.cash.forecast.belowZero')}
                            </StatusBadge>
                        )}
                    </span>
                ),
            },
        ]);
    }, [t, locale, currency, whole]);
    return (
        <DataTable
            data={rows}
            columns={columns}
            getRowId={(r) => r.day}
            selectionEnabled={false}
            resourceName={(plural) => t(plural ? 'erp.cash.forecast.dayPlural' : 'erp.cash.forecast.daySingular')}
            data-testid={`erp-cash-days-${currency}-table`}
        />
    );
}
