'use client';

/**
 * How the register moved between two months (Inflect Business P18): for each
 * pair of accounts the cost and what was written off, from opening through
 * additions, depreciation, impairment and disposals to closing, then the same
 * over all of them with the carrying amount. Every line adds up across.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { assetMoney, defaultMovementWindow, movementLines, rollForwardPath, type MovementLine, type RollForwardWire } from '@/lib/erp/assets/register-ui';
import type { AssetViewProps } from './AssetsClient';
import { ExportLink } from './ExportLink';
import { seedFor } from './use-asset-pages';
import { ASSET_MONEY, assetReadRefusal, useAssetRefusal } from './use-asset-send';

export function MovementsView({ bookId, periods, today, filterDefs, strip, notice, seeds }: AssetViewProps) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const refusal = useAssetRefusal();
    const { state } = useFilters();
    const usual = defaultMovementWindow(periods, today);
    const asked = (code: string | undefined) => (code && periods.some((p) => p.periodCode === code) ? code : null);
    const window = usual ? { from: asked(state.from?.[0]) ?? usual.from, to: asked(state.to?.[0]) ?? usual.to } : null;
    const inOrder = window !== null && window.from <= window.to;
    const path = bookId && window && inOrder ? rollForwardPath(bookId, window.from, window.to) : null;
    const read = useTenantSWR<RollForwardWire>(path, { fallbackData: seedFor(path, seeds.movements) });
    const lines = useMemo(() => movementLines(read.data?.rows ?? []), [read.data]);
    const refused = read.error ? assetReadRefusal(read.error) : null;

    const columns = useMemo(() => {
        const money = (minor: string | null, strong = false) =>
            minor === null ? (
                <span className="text-content-muted">—</span>
            ) : (
                <span className={strong ? 'whitespace-nowrap tabular-nums font-medium text-content-emphasis' : 'whitespace-nowrap tabular-nums'}>
                    {assetMoney(minor, read.data?.currency ?? ASSET_MONEY, locale)}
                </span>
            );
        const figure = (id: string, pick: (l: MovementLine) => string | null) => ({
            id,
            header: t(`erp.assetRegister.movements.${id}`),
            cell: ({ row }: { row: { original: MovementLine } }) => money(pick(row.original), id === 'closing' || row.original.account === null),
        });
        return createColumns<MovementLine>([
            {
                id: 'line',
                header: t('erp.assetRegister.movements.line'),
                cell: ({ row }) => (
                    <span className="flex flex-col">
                        <span className={row.original.account === null ? 'font-medium text-content-emphasis' : 'text-content-default'}>
                            {t(`erp.assetRegister.movements.measure.${row.original.measure}`)}
                        </span>
                        <span className="text-xs text-content-muted">
                            {row.original.account === null
                                ? t('erp.assetRegister.movements.allAccounts')
                                : t('erp.assetRegister.movements.account', { account: row.original.account })}
                        </span>
                    </span>
                ),
            },
            figure('opening', (l) => l.openingMinor),
            figure('added', (l) => l.addedMinor),
            figure('charged', (l) => l.chargedMinor),
            figure('impaired', (l) => l.impairedMinor),
            figure('disposed', (l) => l.disposedMinor),
            figure('closing', (l) => l.closingMinor),
        ]);
    }, [t, locale, read.data]);

    const empty = !window
        ? { title: t('erp.assetRegister.noBooks'), description: t('erp.assetRegister.noBooksDesc') }
        : { title: t('erp.assetRegister.movements.noMovements'), description: t('erp.assetRegister.movements.noMovementsDesc', { from: window.from, to: window.to }) };

    return (
        <EntityListPage<MovementLine>
            header={{
                title: t('erp.assetRegister.title'),
                description: window ? t('erp.assetRegister.movements.description', { from: window.from, to: window.to }) : t('erp.assetRegister.description'),
            }}
            kpis={strip}
            banner={
                notice ??
                (!inOrder && window ? (
                    <InlineNotice variant="warning" id="erp-assets-window-notice">
                        {t('erp.assetRegister.movements.wrongOrder', { from: window.from, to: window.to })}
                    </InlineNotice>
                ) : read.error ? (
                    <InlineNotice variant={refused ? 'warning' : 'error'} id="erp-assets-movements-notice">
                        {refused ? refusal(refused.reason, refused.details) : t('erp.assetRegister.movements.loadFailed')}
                    </InlineNotice>
                ) : read.data && !read.data.agrees ? (
                    <InlineNotice variant="error" id="erp-assets-movements-notice">
                        {t('erp.assetRegister.movements.doesNotAgree', {
                            accounts: read.data.rows.filter((r) => !r.agrees).map((r) => `${r.costAccount} / ${r.accumulatedAccount}`).join(', '),
                        })}
                    </InlineNotice>
                ) : undefined)
            }
            filters={{
                defs: filterDefs,
                toolbarActions: bookId && window && inOrder ? <ExportLink bookId={bookId} periodCode={window.to} /> : undefined,
            }}
            table={{
                data: lines,
                columns,
                loading: read.isLoading && !read.data,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                'data-testid': 'erp-assets-movements-table',
                resourceName: () => t('erp.assetRegister.movements.resource'),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
        />
    );
}
