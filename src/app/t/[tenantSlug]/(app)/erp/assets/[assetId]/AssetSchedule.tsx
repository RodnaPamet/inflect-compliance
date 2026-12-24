'use client';

/**
 * One component's depreciation month by month (Inflect Business P18), the
 * accounting amount beside the tax one: what was posted, newest first, then
 * what is still to come. Only the accounting amount reaches the ledger. A
 * month without an amount reads as a dash, never as zero.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { createColumns, DataTable } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import {
    assetChargesPath, assetMoney, forecastMonths, postedMonths, type AssetChargesWire, type AssetChargeRow, type AssetDetailWire, type ComponentMonth,
} from '@/lib/erp/assets/register-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { ChoiceField } from '../fields';
import { useAssetPages } from '../use-asset-pages';

const chargesOf = (page: AssetChargesWire) => page.charges;

function Amount({ minor, currency }: { minor: string | null; currency: string }) {
    const locale = useLocale();
    return <span className="tabular-nums">{minor === null ? '—' : assetMoney(minor, currency, locale)}</span>;
}

export function AssetSchedule({ asset }: { asset: AssetDetailWire }) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const [componentNo, setComponentNo] = useState(asset.components[0]?.componentNo ?? 1);
    const component = asset.components.find((c) => c.componentNo === componentNo);
    const charges = useAssetPages<AssetChargeRow, AssetChargesWire>(assetChargesPath(asset.bookId, asset.id), chargesOf);
    const posted = useMemo(() => postedMonths(charges.rows, componentNo, charges.hasMore), [charges.rows, charges.hasMore, componentNo]);
    const forecast = useMemo(() => (component ? forecastMonths(component) : []), [component]);
    const options = useMemo(
        () => asset.components.map((c) => ({ value: String(c.componentNo), label: t('erp.assetRegister.detail.componentTitle', { number: c.componentNo, label: c.label }) })),
        [asset.components, t],
    );
    const over = asset.assetStatus === 'DISPOSED';

    const columns = useMemo(() => {
        const amounts = createColumns<ComponentMonth>([
            { id: 'month', header: t('erp.assetRegister.depreciation.month'), accessorFn: (m) => m.periodCode, cell: ({ row }) => <span className="tabular-nums">{row.original.periodCode}</span> },
            { id: 'book', header: t('erp.assetRegister.depreciation.colBook'), cell: ({ row }) => <Amount minor={row.original.bookMinor} currency={asset.currency} /> },
            { id: 'bookTotal', header: t('erp.assetRegister.schedule.colBookTotal'), cell: ({ row }) => <Amount minor={row.original.bookCumulativeMinor} currency={asset.currency} /> },
            { id: 'tax', header: t('erp.assetRegister.depreciation.colTax'), cell: ({ row }) => <Amount minor={row.original.taxMinor} currency={asset.currency} /> },
            { id: 'taxTotal', header: t('erp.assetRegister.schedule.colTaxTotal'), cell: ({ row }) => <Amount minor={row.original.taxCumulativeMinor} currency={asset.currency} /> },
        ]);
        const journal = createColumns<ComponentMonth>([
            {
                id: 'journal',
                header: t('erp.assetRegister.journal'),
                cell: ({ row }) =>
                    row.original.journalId ? (
                        <Link href={`/t/${tenantSlug}/erp/journals/${row.original.journalId}`} className="text-content-info hover:underline">
                            {t('erp.assetRegister.openJournal')}
                        </Link>
                    ) : null,
            },
        ]);
        return { forecast: amounts, posted: [...amounts, ...journal] };
    }, [t, asset.currency, tenantSlug]);
    const resourceName = (plural: boolean) => t(plural ? 'erp.assetRegister.schedule.resourcePlural' : 'erp.assetRegister.schedule.resourceSingular');

    return (
        <div className="space-y-section">
            <p className="text-sm text-content-muted">{t('erp.assetRegister.schedule.description')}</p>
            {asset.components.length > 1 && (
                <div className="max-w-md">
                    <ChoiceField
                        id="erp-asset-schedule-component"
                        label={t('erp.assetRegister.schedule.component')}
                        options={options}
                        value={String(componentNo)}
                        onChange={(value) => value && setComponentNo(Number(value))}
                        // Chooses what is shown; nothing here is filled in.
                        required={false}
                    />
                </div>
            )}
            <section className="space-y-default" aria-label={t('erp.assetRegister.schedule.posted')}>
                <Heading level={2}>{t('erp.assetRegister.schedule.posted')}</Heading>
                {charges.failed ? (
                    <InlineNotice variant="error" id="erp-asset-charges-failed">
                        {t('erp.assetRegister.schedule.loadFailed')}
                    </InlineNotice>
                ) : (
                    <DataTable<ComponentMonth>
                        data={posted}
                        columns={columns.posted}
                        loading={charges.loading}
                        getRowId={(m) => m.periodCode}
                        selectionEnabled={false}
                        data-testid="erp-asset-posted-table"
                        resourceName={resourceName}
                        emptyState={<EmptyState icon={BulletList} title={t('erp.assetRegister.schedule.noPosted')} description={t('erp.assetRegister.schedule.noPostedDesc')} />}
                    />
                )}
                {charges.hasMore && (
                    <Button variant="secondary" onClick={() => void charges.showMore()} loading={charges.loadingMore} disabled={charges.loadingMore} id="erp-asset-charges-more">
                        {t('erp.assetRegister.showMore')}
                    </Button>
                )}
            </section>
            <section className="space-y-default" aria-label={t('erp.assetRegister.schedule.forecast')}>
                <Heading level={2}>{t('erp.assetRegister.schedule.forecast')}</Heading>
                <DataTable<ComponentMonth>
                    data={forecast}
                    columns={columns.forecast}
                    getRowId={(m) => m.periodCode}
                    selectionEnabled={false}
                    data-testid="erp-asset-forecast-table"
                    resourceName={resourceName}
                    emptyState={
                        <EmptyState
                            icon={BulletList}
                            title={t('erp.assetRegister.schedule.nothingAhead')}
                            description={t(over ? 'erp.assetRegister.schedule.nothingAheadDisposed' : 'erp.assetRegister.schedule.nothingAheadDesc')}
                        />
                    }
                />
                {component?.schedules.some((s) => s.forecastTruncated) && <p className="text-sm text-content-muted">{t('erp.assetRegister.schedule.forecastCut')}</p>}
            </section>
        </div>
    );
}
