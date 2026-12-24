'use client';

/**
 * The two tables of a month's stock check (Inflect Business P26): each
 * account, ledger beside stock, and each warehouse from what it held when the
 * month began to what it held at its end. The value stands first and the
 * quantity under it; a difference of zero is quiet and any other is not.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { createColumns, DataTable } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { closeMoney } from '@/lib/erp/close/close-ui';
import { accountDiffers, type StockAccountRow, type StockMonthWire, type StockWarehouseRow } from '@/lib/erp/costing/check-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';

const amount = 'whitespace-nowrap tabular-nums';

export function AccountsTable({ month }: { month: StockMonthWire }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { tenantSlug } = useTenantContext();
    const { currency } = month;
    const columns = useMemo(() => {
        const money = (minor: string) => closeMoney(minor, currency, locale);
        return createColumns<StockAccountRow>([
            {
                id: 'account',
                header: t('erp.stockCheck.month.colAccount'),
                cell: ({ row }) => (
                    <span className="flex flex-col">
                        <span className="tabular-nums text-content-emphasis">{row.original.accountCode}</span>
                        <span className="text-xs text-content-muted">{t(`erp.stockCheck.accountKind.${row.original.accountKind}`)}</span>
                    </span>
                ),
            },
            { id: 'ledger', header: t('erp.stockCheck.month.colLedger'), cell: ({ row }) => <span className={amount}>{money(row.original.ledgerMinor)}</span> },
            {
                id: 'stock',
                header: t('erp.stockCheck.month.colStock'),
                cell: ({ row }) => (
                    <span className="flex flex-col">
                        <span className={amount}>{money(row.original.stockMinor)}</span>
                        {row.original.onTheWayMinor !== '0' && (
                            <span className="text-xs text-content-muted">{t('erp.stockCheck.month.onTheWay', { amount: money(row.original.onTheWayMinor) })}</span>
                        )}
                    </span>
                ),
            },
            { id: 'notPosted', header: t('erp.stockCheck.month.colNotPosted'), cell: ({ row }) => <span className={amount}>{money(row.original.notPostedMinor)}</span> },
            {
                id: 'difference',
                header: t('erp.stockCheck.month.colDifference'),
                cell: ({ row }) => (
                    <span className={`${amount} ${accountDiffers(row.original) ? 'font-semibold text-content-error' : 'text-content-muted'}`}>{money(row.original.differenceMinor)}</span>
                ),
            },
            {
                id: 'other',
                header: t('erp.stockCheck.month.colOther'),
                cell: ({ row }) => {
                    const { count, journals } = row.original.otherJournals;
                    if (count === 0) return <span className="text-content-muted">—</span>;
                    const left = count - journals.length;
                    return (
                        <span className="flex flex-col gap-tight">
                            {journals.map((j) => (
                                <Link key={j.journalId} href={`/t/${tenantSlug}/erp/journals/${encodeURIComponent(j.journalId)}`} className="text-content-info hover:underline">
                                    {t('erp.stockCheck.month.journal', { number: j.number ?? '—', day: formatDate(j.day), amount: money(j.amountMinor) })}
                                </Link>
                            ))}
                            {left > 0 && <span className="text-xs text-content-muted">{journals.length > 0 ? t('erp.stockCheck.more', { count: left }) : t('erp.stockCheck.month.otherCount', { count })}</span>}
                        </span>
                    );
                },
            },
        ]);
    }, [t, locale, currency, tenantSlug]);
    return (
        <section className="space-y-default" aria-labelledby="erp-stock-check-accounts-title">
            <div className="space-y-tight">
                <Heading level={2} id="erp-stock-check-accounts-title">
                    {t('erp.stockCheck.month.accounts')}
                </Heading>
                <p className="text-sm text-content-muted">{t('erp.stockCheck.month.accountsDesc')}</p>
            </div>
            <DataTable<StockAccountRow>
                data={[...month.accounts]}
                columns={columns}
                getRowId={(r) => `${r.accountKind}:${r.accountCode}`}
                selectionEnabled={false}
                resourceName={() => t('erp.stockCheck.month.accounts')}
                emptyState={<p className="text-sm text-content-muted">{t('erp.stockCheck.month.accountsEmpty')}</p>}
                data-testid="erp-stock-check-accounts-table"
            />
        </section>
    );
}

const MOVES = ['opening', 'in', 'out', 'adjustments', 'closing'] as const;

export function WarehousesTable({ month }: { month: StockMonthWire }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { currency } = month;
    const columns = useMemo(
        () =>
            createColumns<StockWarehouseRow>([
                {
                    id: 'warehouse',
                    header: t('erp.stockCheck.colWarehouse'),
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="text-content-emphasis">{row.original.warehouseCode}</span>
                            <span className="text-xs text-content-muted">{t('erp.stockCheck.month.inAccount', { account: row.original.accountCode })}</span>
                        </span>
                    ),
                },
                ...MOVES.map((move) => ({
                    id: move,
                    header: t(`erp.stockCheck.month.move.${move}`),
                    cell: ({ row }: { row: { original: StockWarehouseRow } }) => (
                        <span className="flex flex-col">
                            <span className={amount}>{closeMoney(row.original[move].valueMinor, currency, locale)}</span>
                            <span className="text-xs tabular-nums text-content-muted">{t('erp.stockCheck.month.quantity', { quantity: row.original[move].quantity })}</span>
                        </span>
                    ),
                })),
            ]),
        [t, locale, currency],
    );
    return (
        <section className="space-y-default" aria-labelledby="erp-stock-check-warehouses-title">
            <div className="space-y-tight">
                <Heading level={2} id="erp-stock-check-warehouses-title">
                    {t('erp.stockCheck.month.warehouses')}
                </Heading>
                <p className="text-sm text-content-muted">{t('erp.stockCheck.month.warehousesDesc')}</p>
            </div>
            <DataTable<StockWarehouseRow>
                data={[...month.warehouses]}
                columns={columns}
                getRowId={(r) => r.warehouseId}
                selectionEnabled={false}
                resourceName={() => t('erp.stockCheck.month.warehouses')}
                emptyState={<p className="text-sm text-content-muted">{t('erp.stockCheck.month.warehousesEmpty')}</p>}
                data-testid="erp-stock-check-warehouses-table"
            />
            {month.onTheWay.map((w) => (
                <p key={w.accountCode} className="text-sm text-content-muted">
                    {t('erp.stockCheck.month.onTheWayLine', {
                        account: w.accountCode, opening: closeMoney(w.openingMinor, currency, locale), closing: closeMoney(w.closingMinor, currency, locale),
                    })}
                </p>
            ))}
        </section>
    );
}
