'use client';

/**
 * Goods that came in and have no bill yet, on a chosen day (Inflect Business
 * P26): one row per order line with what is open and for how long. A line
 * whose bill is larger than what came in shows a negative amount.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { closeMoney } from '@/lib/erp/close/close-ui';
import { notBilledPath, type NotBilledRow, type NotBilledWire } from '@/lib/erp/costing/check-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useAssetPages } from '../assets/use-asset-pages';
import type { StockCheckViewProps } from './StockCheckClient';
import { readRefusalOf, useStockCheckRefusal } from './use-check-send';

const linesOf = (page: NotBilledWire) => page.lines;

export function BilledView({ bookId, today, filterDefs, viewSwitch, viewer, seeds, asOf, onAsOf }: StockCheckViewProps & { asOf: string; onAsOf: (day: string) => void }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const refusal = useStockCheckRefusal();
    const { tenantSlug } = useTenantContext();
    const read = useAssetPages<NotBilledRow, NotBilledWire>(bookId ? notBilledPath(bookId, asOf) : null, linesOf, seeds.billed);
    const currency = read.first?.currency ?? 'EUR';
    const none = <span className="text-content-muted">—</span>;
    const refused = read.error ? readRefusalOf(read.error) : null;
    const { seesOrders } = viewer;

    const columns = useMemo(
        () =>
            createColumns<NotBilledRow>([
                {
                    id: 'order',
                    header: t('erp.stockCheck.billed.colOrder'),
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            {seesOrders ? (
                                <Link href={`/t/${tenantSlug}/erp/purchasing?order=${encodeURIComponent(row.original.purchaseOrderId)}`} className="font-medium text-content-info hover:underline">
                                    {row.original.purchaseOrder}
                                </Link>
                            ) : (
                                <span className="text-content-emphasis">{row.original.purchaseOrder}</span>
                            )}
                            <span className="text-xs text-content-muted">{t('erp.stockCheck.billed.line', { number: row.original.lineNo })}</span>
                        </span>
                    ),
                },
                { id: 'supplier', header: t('erp.stockCheck.billed.colSupplier'), cell: ({ row }) => row.original.supplierLabel },
                {
                    id: 'item',
                    header: t('erp.stockCheck.colItem'),
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="text-content-emphasis">{row.original.sku}</span>
                            <span className="text-xs text-content-muted">{row.original.warehouseCode}</span>
                        </span>
                    ),
                },
                {
                    id: 'received',
                    header: t('erp.stockCheck.billed.colReceived'),
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{t('erp.stockCheck.inUnit', { quantity: row.original.receivedQuantity, unit: row.original.unitCode })}</span>,
                },
                {
                    id: 'billed',
                    header: t('erp.stockCheck.billed.colBilled'),
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{t('erp.stockCheck.inUnit', { quantity: row.original.billedQuantity, unit: row.original.unitCode })}</span>,
                },
                {
                    id: 'open',
                    header: t('erp.stockCheck.billed.colOpen'),
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="whitespace-nowrap tabular-nums text-content-emphasis">{closeMoney(row.original.openMinor, currency, locale)}</span>
                            {row.original.openMinor.startsWith('-') && <span className="text-xs text-content-muted">{t('erp.stockCheck.billed.notCome')}</span>}
                        </span>
                    ),
                },
                {
                    id: 'age',
                    header: t('erp.stockCheck.billed.colAge'),
                    cell: ({ row }) =>
                        row.original.openSince && row.original.ageDays !== null ? (
                            <span className="flex flex-col">
                                <span className="tabular-nums">{t('erp.stockCheck.billed.days', { count: row.original.ageDays })}</span>
                                <span className="whitespace-nowrap text-xs text-content-muted">{t('erp.stockCheck.billed.since', { day: formatDate(row.original.openSince) })}</span>
                            </span>
                        ) : (
                            <span className="text-content-muted">—</span>
                        ),
                },
            ]),
        [t, locale, currency, seesOrders, tenantSlug],
    );

    return (
        <EntityListPage<NotBilledRow>
            header={{ title: t('erp.stockCheck.title'), description: t('erp.stockCheck.billed.description') }}
            kpis={
                <div className="space-y-default">
                    <div className="grid grid-cols-2 gap-default md:grid-cols-4" id="erp-stock-billed-figures">
                        <KPIStat
                            size="sm"
                            label={t('erp.stockCheck.billed.kpiOpen')}
                            value={read.first ? closeMoney(read.first.openMinor, currency, locale) : none}
                            description={t('erp.stockCheck.billed.kpiOpenDesc', { day: formatDate(asOf) })}
                            data-testid="erp-stock-billed-kpi-open"
                        />
                        <KPIStat
                            size="sm"
                            label={t('erp.stockCheck.billed.kpiWithout')}
                            value={read.first ? closeMoney(read.first.withoutOrderMinor, currency, locale) : none}
                            description={t('erp.stockCheck.billed.kpiWithoutDesc')}
                            tone={read.first && read.first.withoutOrderMinor !== '0' ? 'attention' : 'default'}
                            data-testid="erp-stock-billed-kpi-without"
                        />
                    </div>
                    {viewSwitch}
                </div>
            }
            banner={
                read.failed ? (
                    <InlineNotice variant={refused ? 'warning' : 'error'} id="erp-stock-billed-notice">
                        {refused ? refusal(refused) : t('erp.stockCheck.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{
                defs: filterDefs,
                toolbarActions: (
                    <DatePicker
                        id="erp-stock-billed-day"
                        aria-label={t('erp.stockCheck.billed.asOf')}
                        align="end"
                        value={parseYMD(asOf)}
                        onChange={(day) => onAsOf(toYMD(day) ?? today)}
                    />
                ),
            }}
            table={{
                data: read.rows,
                columns,
                loading: read.loading,
                getRowId: (r) => r.purchaseOrderLineId,
                selectionEnabled: false,
                'data-testid': 'erp-stock-billed-table',
                resourceName: (plural) => (plural ? t('erp.stockCheck.billed.resourcePlural') : t('erp.stockCheck.billed.resourceSingular')),
                emptyState: bookId ? (
                    <EmptyState icon={BulletList} title={t('erp.stockCheck.billed.emptyTitle')} description={t('erp.stockCheck.billed.emptyDesc', { day: formatDate(asOf) })} />
                ) : (
                    <EmptyState icon={BulletList} title={t('erp.stockCheck.noBooks')} description={t('erp.stockCheck.noBooksDesc')} />
                ),
            }}
            tableFooter={
                read.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void read.showMore()} loading={read.loadingMore} disabled={read.loadingMore} id="erp-stock-billed-more">
                            {t('erp.stockCheck.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        />
    );
}
