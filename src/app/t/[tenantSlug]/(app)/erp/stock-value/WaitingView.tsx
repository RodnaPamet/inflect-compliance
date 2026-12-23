'use client';

/**
 * Goods that cannot be valued yet (Inflect Business P26): why, in words, and
 * what ends the wait. Where a person ends it by saying what the goods cost,
 * the row offers it; the rest name the step that does.
 */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { costHoldsPath, ERP_COST_HOLD_CODES, holdEnd, knownCode, quantityText, stockValueLinks, unitCostText, type CostHoldRow, type CostHoldsWire } from '@/lib/erp/costing/value-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useErpT } from '../_shared/use-erp-ui';
import { StateCostModal } from './StateCostModal';
import type { StockValueViewProps } from './StockValueClient';
import { useValuePages, type PageShape } from './use-value-pages';

const PAGES: PageShape<CostHoldsWire, CostHoldRow> = { param: 'cursor', rows: (p) => p.items, next: (p) => p.nextCursor };

export function WaitingView({ bookId, today, filterDefs, strip, notice, seeds, valued, go, refresh }: StockValueViewProps) {
    const t = useErpT();
    const locale = useLocale();
    const toast = useToast();
    const { tenantSlug } = useTenantContext();
    const { state } = useFilters();
    const [stating, setStating] = useState<CostHoldRow | null>(null);
    const [warehouseId, holdCode] = [state.warehouse?.[0], state.hold?.[0]];
    const list = useValuePages(bookId ? costHoldsPath(bookId, { warehouseId, holdCode }) : null, PAGES, seeds.holds);
    const { reread } = list;
    useEffect(() => {
        if (valued > 0) reread();
    }, [valued, reread]);

    const columns = useMemo(() => {
        const links = stockValueLinks(tenantSlug);
        return createColumns<CostHoldRow>([
            {
                id: 'item',
                header: t('erp.stockValue.col.item'),
                accessorFn: (r) => r.sku,
                cell: ({ row }) => (
                    <span className="flex flex-col">
                        <span className="text-content-emphasis">{row.original.itemLabel}</span>
                        <span className="font-mono text-xs text-content-muted">{row.original.sku} · {row.original.warehouseCode}</span>
                    </span>
                ),
            },
            {
                id: 'from',
                header: t('erp.stockValue.col.from'),
                cell: ({ row }) => (
                    <span className="flex flex-col">
                        {row.original.movementId ? (
                            <Link href={links.movement(row.original.movementId)} className="whitespace-nowrap text-content-info hover:underline">{t('erp.stockValue.link.movement', { number: row.original.movementNumber })}</Link>
                        ) : (
                            <span>{t('erp.stockValue.waiting.opening')}</span>
                        )}
                        <span className="whitespace-nowrap text-xs text-content-muted">{formatDate(row.original.occurredDay)}</span>
                    </span>
                ),
            },
            { id: 'quantity', header: t('erp.stockValue.col.quantity'), cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{quantityText(row.original.quantity, row.original.unitCode, locale)}</span> },
            {
                id: 'why',
                header: t('erp.stockValue.col.why'),
                accessorFn: (r) => r.holdCode,
                cell: ({ row }) => {
                    const h = row.original;
                    const code = knownCode(ERP_COST_HOLD_CODES, h.holdCode);
                    return (
                        <span className="block max-w-80 whitespace-normal">
                            <span className="block text-content-default">{t(`erp.stockValue.hold.${code}`)}</span>
                            <span className="block text-xs text-content-muted">{t(h.stated ? 'erp.stockValue.waiting.stated' : `erp.stockValue.holdEnds.${code}`)}</span>
                            {h.orderPrice && (
                                <span className="block text-xs text-content-muted">{t('erp.stockValue.waiting.orderPrice', { price: unitCostText(h.orderPrice.unitPrice, h.orderPrice.currency, locale), unit: h.unitCode })}</span>
                            )}
                        </span>
                    );
                },
            },
            {
                id: 'actions',
                header: t('erp.stockValue.col.next'),
                cell: ({ row }) => {
                    const h = row.original;
                    if (h.proposed) return <Button variant="ghost" size="sm" onClick={() => go('changes')}>{t('erp.stockValue.waiting.proposed', { number: h.proposed.number })}</Button>;
                    if (h.canState) return <Button variant="secondary" size="sm" onClick={() => setStating(h)} id={`erp-stock-value-cost-${h.id}`}>{t('erp.stockValue.waiting.cost')}</Button>;
                    if (holdEnd(h.holdCode) === 'setup') return <Button variant="ghost" size="sm" onClick={() => go('setup')}>{t('erp.stockValue.toSetup')}</Button>;
                    if (holdEnd(h.holdCode) === 'month') return <Link href={`/t/${tenantSlug}/erp/close`} className="text-content-info hover:underline">{t('erp.stockValue.waiting.toMonths')}</Link>;
                    return null;
                },
            },
        ]);
    }, [t, locale, tenantSlug, go]);

    const empty = !bookId
        ? { title: t('erp.stockValue.emptyBooks'), description: t('erp.stockValue.emptyBooksDesc') }
        : warehouseId || holdCode
          ? { title: t('erp.stockValue.waiting.emptyMatching'), description: t('erp.stockValue.emptyMatchingDesc') }
          : { title: t('erp.stockValue.waiting.empty'), description: t('erp.stockValue.waiting.emptyDesc') };
    const again = () => {
        reread();
        refresh();
    };
    return (
        <EntityListPage<CostHoldRow>
            header={{ title: t('erp.stockValue.title'), description: t('erp.stockValue.waiting.description') }}
            kpis={strip}
            banner={notice || list.failed ? <>{notice}{list.failed && <InlineNotice variant="error" id="erp-stock-waiting-failed">{t('erp.stockValue.loadFailed')}</InlineNotice>}</> : undefined}
            filters={{ defs: filterDefs }}
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                'data-testid': 'erp-stock-waiting-table',
                resourceName: (plural) => t(plural ? 'erp.stockValue.waiting.resourcePlural' : 'erp.stockValue.waiting.resource'),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-stock-waiting-more">{t('erp.stockValue.showMore')}</Button>
                    </div>
                ) : undefined
            }
        >
            {stating && bookId && (
                <StateCostModal
                    bookId={bookId}
                    today={today}
                    first={stating}
                    rows={list.rows.filter((r) => r.canState && r.holdCode === stating.holdCode)}
                    onClose={() => setStating(null)}
                    onDone={(number) => {
                        setStating(null);
                        toast.success(t('erp.stockValue.prepared', { number }));
                        again();
                    }}
                />
            )}
        </EntityListPage>
    );
}
