'use client';

/**
 * A month's stock held against the ledger (Inflect Business P26), read before
 * the month is closed. One sentence says whether they agree, and it says so
 * only when something was compared, nothing waits and every difference is
 * zero. Under it stands what waits, each warehouse from its opening to its
 * closing value, each account, and the items whose records do not add up.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { closeMoney } from '@/lib/erp/close/close-ui';
import {
    STOCK_STANDING_VARIANT,
    stockDifferences,
    stockMonthPath,
    stockStanding,
    stockWaitKey,
    stockWaitPlace,
    type StockItemRow,
    type StockMonthWire,
    type StockWait,
    type StockWaitPlace,
} from '@/lib/erp/costing/check-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useAssetPages } from '../assets/use-asset-pages';
import { ItemsTable } from './ItemsTable';
import { AccountsTable, WarehousesTable } from './MonthTables';
import type { StockCheckViewProps } from './StockCheckClient';
import { readRefusalOf, useStockCheckRefusal } from './use-check-send';

const itemsOf = (page: StockMonthWire) => page.items;
const isDay = (ref: string) => /^\d{4}-\d{2}-\d{2}$/.test(ref);

/** What keeps the month from being checked in full, and where each is cleared. */
function Waits({ waiting, bookId, periodCode, seesOrders }: { waiting: readonly StockWait[]; bookId: string; periodCode: string; seesOrders: boolean }) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const base = `/t/${tenantSlug}/erp`;
    const book = `book=${encodeURIComponent(bookId)}`;
    const href: Record<StockWaitPlace, string> = {
        value: `${base}/stock-value?${book}`,
        journals: `${base}/journals?${book}&status=DRAFT&period=${periodCode}`,
        bills: `${base}/purchasing/bill-matches`,
    };
    return (
        <section className="space-y-default" aria-labelledby="erp-stock-check-waits-title" id="erp-stock-check-waits">
            <Heading level={2} id="erp-stock-check-waits-title">
                {t('erp.stockCheck.month.waits')}
            </Heading>
            <ul className="space-y-compact">
                {waiting.map((w) => {
                    const place = stockWaitPlace(w.code);
                    const left = w.count - w.refs.length;
                    return (
                        <ShadedRow as="li" key={w.code} className="space-y-tight text-sm">
                            <p className="text-content-emphasis">{t(`erp.stockCheck.wait.${stockWaitKey(w.code)}`)}</p>
                            <p className="break-words text-content-muted">
                                {t('erp.stockCheck.month.waitCount', { count: w.count })}
                                {w.refs.length > 0 && ` · ${w.refs.map((r) => (isDay(r) ? formatDate(r) : r)).join(', ')}`}
                                {left > 0 && w.refs.length > 0 && ` ${t('erp.stockCheck.more', { count: left })}`}
                            </p>
                            {place && (place !== 'bills' || seesOrders) && (
                                <Link href={href[place]} className="inline-flex min-h-11 items-center font-medium text-content-info hover:underline md:min-h-0">
                                    {t(`erp.stockCheck.waitPlace.${place}`)}
                                </Link>
                            )}
                        </ShadedRow>
                    );
                })}
            </ul>
        </section>
    );
}

export function MonthView({ bookId, today, filterDefs, viewSwitch, viewer, seeds, periodCode }: StockCheckViewProps & { periodCode: string | null }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const refusal = useStockCheckRefusal();
    const [openItem, setOpenItem] = useState<StockItemRow | null>(null);
    const read = useAssetPages<StockItemRow, StockMonthWire>(bookId && periodCode ? stockMonthPath(bookId, periodCode) : null, itemsOf, seeds.month);
    const month = read.first;
    const standing = month ? stockStanding(month, read.rows, read.hasMore) : null;
    const counts = month ? stockDifferences(month, read.rows) : null;
    const money = (minor: string) => closeMoney(minor, month?.currency ?? 'EUR', locale);
    const none = <span className="text-content-muted">—</span>;
    const live = month?.live ? month : null;
    const stockTotal = live ? live.accounts.filter((a) => a.accountKind === 'INVENTORY').reduce((sum, a) => sum + BigInt(a.stockMinor), BigInt(0)).toString() : null;
    const refused = read.error ? readRefusalOf(read.error) : null;

    const headline = read.failed ? (
        <InlineNotice variant={refused ? 'warning' : 'error'} id="erp-stock-check-notice">
            {refused ? refusal(refused) : t('erp.stockCheck.loadFailed')}
        </InlineNotice>
    ) : month && standing && counts ? (
        <InlineNotice variant={STOCK_STANDING_VARIANT[standing]} id="erp-stock-check-standing">
            {t(`erp.stockCheck.standing.${standing}`, { period: month.periodCode, accounts: counts.accounts, items: counts.items, waiting: counts.waiting })}
            {live && live.endDay >= today && ` ${t('erp.stockCheck.month.notEnded')}`}
        </InlineNotice>
    ) : undefined;

    return (
        <EntityListPage
            header={{ title: t('erp.stockCheck.title'), description: t('erp.stockCheck.month.description') }}
            banner={headline}
            kpis={
                <div className="space-y-default">
                    <div className="grid grid-cols-2 gap-default md:grid-cols-4" id="erp-stock-check-figures">
                        <KPIStat
                            size="sm"
                            label={t('erp.stockCheck.month.kpiValue')}
                            value={stockTotal !== null ? money(stockTotal) : none}
                            description={live ? t('erp.stockCheck.month.kpiValueDesc', { day: formatDate(live.endDay) }) : undefined}
                            data-testid="erp-stock-check-kpi-value"
                        />
                        <KPIStat
                            size="sm"
                            label={t('erp.stockCheck.month.kpiAccounts')}
                            value={live && counts ? counts.accounts : none}
                            tone={live && counts && counts.accounts > 0 ? 'attention' : 'default'}
                            data-testid="erp-stock-check-kpi-accounts"
                        />
                        <KPIStat
                            size="sm"
                            label={t('erp.stockCheck.month.kpiWaiting')}
                            value={live && counts ? counts.waiting : none}
                            tone={live && counts && counts.waiting > 0 ? 'attention' : 'default'}
                            data-testid="erp-stock-check-kpi-waiting"
                        />
                        <KPIStat
                            size="sm"
                            label={t('erp.stockCheck.month.kpiItems')}
                            value={live && counts ? `${counts.items}${read.hasMore ? '+' : ''}` : none}
                            tone={live && counts && counts.items > 0 ? 'attention' : 'default'}
                            data-testid="erp-stock-check-kpi-items"
                        />
                    </div>
                    {viewSwitch}
                </div>
            }
            filters={{ defs: filterDefs }}
            body={
                !bookId || !periodCode ? (
                    <InlineEmptyState title={t('erp.stockCheck.noBooks')} description={t('erp.stockCheck.noBooksDesc')} />
                ) : !month ? (
                    read.failed ? null : <p className="text-sm text-content-muted">{t('erp.stockCheck.loading')}</p>
                ) : !live ? null : (
                    <div className="space-y-section" id="erp-stock-check-month">
                        {live.waiting.length > 0 && <Waits waiting={live.waiting} bookId={bookId} periodCode={live.periodCode} seesOrders={viewer.seesOrders} />}
                        <AccountsTable month={live} />
                        <WarehousesTable month={live} />
                        <ItemsTable
                            rows={read.rows}
                            currency={live.currency}
                            hasMore={read.hasMore}
                            loadingMore={read.loadingMore}
                            onMore={() => void read.showMore()}
                            open={openItem}
                            onOpen={setOpenItem}
                            seesOrders={viewer.seesOrders}
                        />
                    </div>
                )
            }
        />
    );
}
