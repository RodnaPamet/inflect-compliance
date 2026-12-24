'use client';

/**
 * What the value of one item in one warehouse is made of (Inflect Business
 * P26): the method and accounts it is kept by, the arrivals still in it when
 * the first in goes out first, and every change, newest first, with the
 * journal and the document behind it.
 */
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import {
    ERP_VALUE_EFFECTS,
    knownCode,
    quantityText,
    stockValueLinks,
    stockValuePath,
    unitCostText,
    valueEntriesPath,
    valueMoney,
    type StockValueRow,
    type StockValueWire,
    type ValueEntriesWire,
    type ValueEntryRow,
} from '@/lib/erp/costing/value-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import { useErpT } from '../_shared/use-erp-ui';
import { useValuePages, type PageShape } from './use-value-pages';

const PAGES: PageShape<ValueEntriesWire, ValueEntryRow> = { param: 'beforeNo', rows: (p) => p.items, next: (p) => p.nextBefore };
const LINK = 'font-medium text-content-info hover:underline';

function EntryCard({ entry, currency, onChanges }: { entry: ValueEntryRow; currency: string; onChanges: () => void }) {
    const t = useErpT();
    const locale = useLocale();
    const { tenantSlug } = useTenantContext();
    const links = stockValueLinks(tenantSlug);
    return (
        <ShadedRow as="li" className="space-y-tight text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight">
                <span className="font-medium text-content-emphasis">{t(`erp.stockValue.effect.${knownCode(ERP_VALUE_EFFECTS, entry.effect)}`)}</span>
                <span className="tabular-nums text-content-emphasis">{valueMoney(entry.valueDeltaMinor, currency, locale, true)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-default gap-y-tight text-content-muted">
                <span>{formatDate(entry.entryDay)}</span>
                {entry.late && <StatusBadge variant="info">{t('erp.stockValue.sheet.late', { day: formatDate(entry.occurredDay) })}</StatusBadge>}
                {!/^-?0([.]0+)?$/.test(entry.quantityDelta) && <span className="tabular-nums">{quantityText(entry.quantityDelta, entry.unitCode, locale, true)}</span>}
                <span className="tabular-nums">{t('erp.stockValue.sheet.after', { amount: valueMoney(entry.valueAfterMinor, currency, locale), quantity: quantityText(entry.quantityAfter, entry.unitCode, locale) })}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-default gap-y-tight">
                {entry.movement?.id && <Link href={links.movement(entry.movement.id)} className={LINK}>{t('erp.stockValue.link.movement', { number: entry.movement.number })}</Link>}
                {entry.purchaseOrder && <Link href={links.purchaseOrder(entry.purchaseOrder.id)} className={LINK}>{entry.purchaseOrder.code}</Link>}
                {entry.salesOrder && <Link href={links.salesOrder(entry.salesOrder.id)} className={LINK}>{entry.salesOrder.code}</Link>}
                {entry.adjustment && (
                    <Button variant="ghost" size="xs" onClick={onChanges}>{t('erp.stockValue.link.change', { number: entry.adjustment.number })}</Button>
                )}
                {entry.journal ? (
                    <Link href={links.journal(entry.journal.id)} className={LINK}>{entry.journal.number === null ? t('erp.stockValue.openJournal') : t('erp.stockValue.link.journal', { number: entry.journal.number })}</Link>
                ) : (
                    <span className="text-content-muted">{t('erp.stockValue.sheet.notPosted')}</span>
                )}
            </div>
        </ShadedRow>
    );
}

export function ValueSheet({ bookId, row, currency, onClose, onChanges }: { bookId: string; row: StockValueRow; currency: string; onClose: () => void; onChanges: () => void }) {
    const t = useErpT();
    const locale = useLocale();
    const { tenantSlug } = useTenantContext();
    const read = useTenantSWR<StockValueWire>(stockValuePath(bookId, row.id));
    const entries = useValuePages(valueEntriesPath(bookId, row.id), PAGES);
    const pool = read.data;
    const policy = pool?.policy;
    return (
        <RecordSheet
            id="erp-stock-value-sheet"
            title={row.itemLabel}
            description={t('erp.stockValue.sheet.where', { sku: row.sku, warehouse: row.warehouseCode })}
            failed={Boolean(read.error)}
            ready={pool !== undefined}
            onClose={onClose}
        >
            {pool && (
                <>
                    <Facts
                        id="erp-stock-value-facts"
                        rows={[
                            [t('erp.stockValue.col.value'), <span key="v" className="tabular-nums text-content-emphasis">{valueMoney(pool.valueMinor, currency, locale)}</span>],
                            [t('erp.stockValue.col.quantity'), quantityText(pool.quantity, pool.unitCode, locale)],
                            [t('erp.stockValue.col.unitCost'), unitCostText(pool.unitCost, currency, locale)],
                            [t('erp.stockValue.col.writtenDown'), valueMoney(pool.writtenDownMinor, currency, locale)],
                            [t('erp.stockValue.col.method'), t(`erp.stockValue.method.${pool.costMethod}`)],
                            ...(policy
                                ? ([
                                      [t('erp.stockValue.sheet.policy'), t('erp.stockValue.sheet.policyLine', { number: policy.revision, day: formatDate(policy.effectiveFrom) })],
                                      [t('erp.stockValue.account.inventoryAccount'), policy.inventoryAccount],
                                      [t('erp.stockValue.account.costOfSalesAccount'), policy.costOfSalesAccount],
                                      [t('erp.stockValue.account.receivedAccount'), policy.receivedAccount],
                                      [t('erp.stockValue.account.writeDownAccount'), policy.writeDownAccount],
                                  ] as const)
                                : []),
                        ]}
                    />
                    {pool.costMethod === 'FIFO' && (
                        <SheetSection id="erp-stock-value-layers" title={t('erp.stockValue.sheet.layers')} hint={t('erp.stockValue.sheet.layersHint')}>
                            {pool.layers.length === 0 ? (
                                <p className="text-sm text-content-muted">{t('erp.stockValue.sheet.layersEmpty')}</p>
                            ) : (
                                <ul className="space-y-tight">
                                    {pool.layers.map((l) => (
                                        <ShadedRow as="li" key={l.id} className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight text-sm">
                                            <span className="flex flex-wrap gap-x-compact">
                                                <span className="text-content-emphasis">{formatDate(l.acquiredDay)}</span>
                                                {l.purchaseOrder && <Link href={stockValueLinks(tenantSlug).purchaseOrder(l.purchaseOrder.id)} className={LINK}>{l.purchaseOrder.code}</Link>}
                                            </span>
                                            <span className="tabular-nums text-content-muted">
                                                {t('erp.stockValue.sheet.layerLine', { quantity: quantityText(l.quantity, pool.unitCode, locale), cost: unitCostText(l.unitCost, currency, locale), amount: valueMoney(l.valueMinor, currency, locale) })}
                                            </span>
                                        </ShadedRow>
                                    ))}
                                </ul>
                            )}
                            {pool.layerCount > pool.layers.length && <p className="text-sm text-content-muted">{t('erp.stockValue.sheet.layersMore', { shown: pool.layers.length, count: pool.layerCount })}</p>}
                        </SheetSection>
                    )}
                    <SheetSection id="erp-stock-value-entries" title={t('erp.stockValue.sheet.entries')}>
                        {entries.failed && <p className="text-sm text-content-error" role="alert">{t('erp.stockValue.loadFailed')}</p>}
                        {entries.loading ? (
                            <p className="text-sm text-content-muted">{t('erp.stockValue.loading')}</p>
                        ) : (
                            <ul className="space-y-tight">
                                {entries.rows.map((e) => <EntryCard key={e.id} entry={e} currency={currency} onChanges={onChanges} />)}
                            </ul>
                        )}
                        {entries.hasMore && (
                            <Button variant="secondary" size="sm" onClick={() => void entries.showMore()} loading={entries.loadingMore} disabled={entries.loadingMore} id="erp-stock-value-entries-more">
                                {t('erp.stockValue.showMore')}
                            </Button>
                        )}
                    </SheetSection>
                </>
            )}
        </RecordSheet>
    );
}
