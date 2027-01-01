'use client';

/**
 * What the tables of a margin share (Infleqt Audit 8a, 8c): the figure columns, a product's periods,
 * and the listed products, of the whole run or of one product group.
 */
import { useCallback, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { createColumns, DataTable } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import type { MarginResultRow, MarginResultsPageView, MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';
import { apiGet } from '@/lib/api-client';
import type { MarginCell, MarginFigure } from '@/lib/audit-inventory/margin';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { marginResultsPath, useMarginWords, type MarginWords } from '../_components/margin-ui';

/** Revenue, cost, margin and its rate, as every table here shows them. */
export function figureColumns<T extends MarginFigure>(words: MarginWords, currency: string | null) {
    const { t, cents, number } = words;
    return [
        {
            id: 'revenue',
            header: t('run.revenue'),
            accessorFn: (r: T) => Number(r.revenue),
            cell: ({ row: { original: r } }: { row: { original: T } }) => <span className="tabular-nums">{cents(r.revenue, currency)}</span>,
        },
        {
            id: 'cost',
            header: t('run.cost'),
            accessorFn: (r: T) => Number(r.cost),
            cell: ({ row: { original: r } }: { row: { original: T } }) => (
                <span className="block tabular-nums">
                    {cents(r.cost, currency)}
                    {r.costedLines < r.lines && <span className="block text-xs text-content-muted">{t('run.lines', { costed: number(r.costedLines), lines: number(r.lines) })}</span>}
                    {r.purchaseCostedLines > 0 && <span className="block text-xs text-content-muted">{t('run.fromPurchases', { count: r.purchaseCostedLines })}</span>}
                </span>
            ),
        },
        {
            id: 'margin',
            header: t('run.margin'),
            accessorFn: (r: T) => (r.margin === null ? null : Number(r.margin)),
            cell: ({ row: { original: r } }: { row: { original: T } }) => <span className="tabular-nums">{r.margin === null ? '—' : cents(r.margin, currency)}</span>,
        },
        {
            id: 'percent',
            header: t('run.marginPercent'),
            accessorFn: (r: T) => r.margin,
            cell: ({ row: { original: r } }: { row: { original: T } }) => <span className="tabular-nums">{words.percent(r)}</span>,
        },
    ];
}

/** A product's periods, one line each: revenue and margin. */
export function PeriodsOf({ cells, run, words }: { cells: MarginCell[]; run: MarginRunView; words: MarginWords }) {
    return (
        <ul className="space-y-0.5 text-xs text-content-muted tabular-nums">
            {cells.map((cell) => (
                <li key={cell.startOn}>
                    {words.periodName(cell.startOn, run.parameters.period)}: {words.cents(cell.revenue, run.list.currency)} · {words.percent(cell)}
                </li>
            ))}
        </ul>
    );
}

/**
 * The listed products, the largest revenue first, a page at a time. With `of`, only those listed
 * under one product group (8c): a product is listed under the group it was last sold in.
 */
export function Products({ run, of }: { run: MarginRunView; of?: { group: string | null; items?: number } }) {
    const words = useMarginWords();
    const { t, tData, number } = words;
    const apiUrl = useTenantApiUrl();
    const group = of?.group;
    const first = useTenantSWR<MarginResultsPageView>(marginResultsPath(run.id, undefined, group), { keepPreviousData: false });
    const [more, setMore] = useState<{ rows: MarginResultRow[]; nextAfter: string | null } | null>(null);
    const [reading, setReading] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const rows = useMemo(() => [...(first.data?.rows ?? []), ...(more?.rows ?? [])], [first.data, more]);
    const nextAfter = more ? more.nextAfter : (first.data?.nextAfter ?? null);
    const readMore = useCallback(async () => {
        if (nextAfter === null) return;
        setReading(true);
        setFailed(null);
        try {
            const page = await apiGet<MarginResultsPageView>(apiUrl(marginResultsPath(run.id, nextAfter, group)));
            setMore((was) => ({ rows: [...(was?.rows ?? []), ...page.rows], nextAfter: page.nextAfter }));
        } catch (err) {
            setFailed(extractMutationError(err, tData('loadFailed')));
        } finally {
            setReading(false);
        }
    }, [apiUrl, run.id, nextAfter, group, tData]);
    const columns = useMemo(
        () =>
            createColumns<MarginResultRow>([
                {
                    id: 'product',
                    header: t('run.product'),
                    accessorFn: (r) => r.rank,
                    cell: ({ row: { original: r } }) => (
                        <span className="block min-w-0 wrap-anywhere md:max-w-xs md:whitespace-normal">
                            <span className="block font-medium text-content-emphasis">{r.code}</span>
                            {r.name && <span className="block text-xs text-content-muted">{r.name}</span>}
                            {of === undefined && <span className="block text-xs text-content-muted">{words.group(r.group)}</span>}
                        </span>
                    ),
                },
                {
                    id: 'quantity',
                    header: t('run.quantity'),
                    meta: { cardHidden: true },
                    accessorFn: (r) => Number(r.quantity),
                    cell: ({ row: { original: r } }) => <span className="tabular-nums">{words.pieces(r.quantity, r.unit)}</span>,
                },
                ...figureColumns<MarginResultRow>(words, run.list.currency),
                {
                    id: 'periods',
                    header: t('run.periods'),
                    meta: { cardHidden: true },
                    accessorFn: (r) => r.periods.length,
                    cell: ({ row: { original: r } }) => <PeriodsOf cells={r.periods} run={run} words={words} />,
                },
            ]),
        [t, words, run, of],
    );
    const id = of === undefined ? 'margin-products' : 'margin-group-products';
    return (
        <section className="space-y-default" aria-labelledby={`${id}-heading`}>
            <Heading level={of === undefined ? 2 : 3} id={`${id}-heading`}>
                {t(of === undefined ? 'run.products' : 'trends.group.products')}
            </Heading>
            {of === undefined ? (
                <p className="text-sm text-content-muted">{t('run.productsListed', { listed: number(run.figures.listed) })}</p>
            ) : (
                <p className="text-sm text-content-muted" id="margin-group-listed">
                    {first.data && t('trends.group.listedIn', { listed: first.data.listed, count: number(first.data.listed) })}{' '}
                    {of.items !== undefined && t('trends.group.soldIn', { items: of.items, count: number(of.items) })} {t('trends.group.byLast')}
                </p>
            )}
            <DataTable
                data-testid={`${id}-table`}
                data={rows}
                columns={columns}
                getRowId={(r) => String(r.rank)}
                selectionEnabled={false}
                loading={!first.data && !first.error}
                error={first.error ? extractMutationError(first.error, tData('loadFailed')) : undefined}
                resourceName={(plural) => t(plural ? 'resourcePlural' : 'resourceSingular')}
            />
            {failed && (
                <InlineNotice variant="error" id={`${id}-failed`}>
                    {failed}
                </InlineNotice>
            )}
            {nextAfter !== null && (
                <Button variant="secondary" size="sm" onClick={() => void readMore()} loading={reading} disabled={reading} id={`${id}-more`}>
                    {t('run.more')}
                </Button>
            )}
        </section>
    );
}
