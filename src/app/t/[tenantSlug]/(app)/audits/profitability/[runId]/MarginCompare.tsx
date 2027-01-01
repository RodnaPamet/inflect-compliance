'use client';

/**
 * A MARGIN BESIDE AN EARLIER YEAR'S (Infleqt Audit 8d): the auditor picks a margin of an earlier
 * audit of this client, and sees the whole, each product group and each product of both years,
 * the earlier in this year's currency. A rate that moved by the sharp points or more is marked,
 * and a product or a group in one year only is named as such, with why, never as a change from
 * zero. Everything is what the server compared; nothing is worked out here.
 */
import { useCallback, useMemo, useState } from 'react';

import { StatusBadge } from '@/components/ui/status-badge';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { createColumns, DataTable } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import type { ComparedProduct, MarginCompareChoice, MarginCompareView } from '@/app-layer/usecases/audit-inventory-margin-compare';
import type { MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';
import { apiGet } from '@/lib/api-client';
import { COMPARE_WHICH, type CompareWhich, type ComparedFigure, type ComparedRow } from '@/lib/audit-inventory/margin-compare';
import { LEV_FOR_ONE_EURO } from '@/lib/audit-inventory/valuation';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { wholeChoice } from '../../datasets/_components/dataset-ui';
import { runPath } from '../../inventory/valuation/_components/valuation-ui';
import { useMarginWords, type MarginWords } from '../_components/margin-ui';

const comparablePath = (runId: string) => `${runPath(runId)}/comparable`;
const comparePath = (runId: string, earlierId: string, which: CompareWhich, after?: string) =>
    `${runPath(runId)}/compare?${new URLSearchParams({ with: earlierId, ...(which === 'ALL' ? {} : { which }), ...(after ? { after } : {}) }).toString()}`;

const COUNT_OF: Record<CompareWhich, keyof MarginCompareView['counts']> = { ALL: 'all', MOVED: 'moved', LATER_ONLY: 'laterOnly', EARLIER_ONLY: 'earlierOnly' };

/** A year's figure of a row: its revenue over its rate, or why it has none that year. */
function YearCell<K>({ row, year, words, currency }: { row: ComparedRow<K>; year: 'later' | 'earlier'; words: MarginWords; currency: string | null }) {
    const figure: ComparedFigure | null = row[year];
    const { t } = words;
    if (figure === null) return <span className="text-xs text-content-muted">{row.absent ? t(`compare.absent.${row.absent.from}.${row.absent.because}`) : '—'}</span>;
    return (
        <span className="block tabular-nums">
            {words.cents(figure.revenue, currency)}
            <span className="block text-xs text-content-muted">{words.percent(figure)}</span>
        </span>
    );
}

function MoveCell<K>({ row, words }: { row: ComparedRow<K>; words: MarginWords }) {
    const { t } = words;
    if (row.movePoints === null) return <span className="text-content-muted">—</span>;
    return (
        <span className="inline-flex flex-wrap items-center gap-compact tabular-nums">
            {t('compare.points', { points: row.movePoints })}
            {row.moved && <StatusBadge variant="warning">{t('compare.moved')}</StatusBadge>}
        </span>
    );
}

function yearColumns<R extends ComparedRow<unknown>>(words: MarginWords, currency: string | null) {
    const { t } = words;
    return [
        { id: 'later', header: t('compare.thisYear'), accessorFn: (r: R) => (r.later ? Number(r.later.revenue) : null), cell: ({ row: { original: r } }: { row: { original: R } }) => <YearCell row={r} year="later" words={words} currency={currency} /> },
        { id: 'earlier', header: t('compare.earlierYear'), accessorFn: (r: R) => (r.earlier ? Number(r.earlier.revenue) : null), cell: ({ row: { original: r } }: { row: { original: R } }) => <YearCell row={r} year="earlier" words={words} currency={currency} /> },
        { id: 'move', header: t('compare.move'), accessorFn: (r: R) => (r.movePoints === null ? null : Number(r.movePoints)), cell: ({ row: { original: r } }: { row: { original: R } }) => <MoveCell row={r} words={words} /> },
    ];
}

/** The products of both years, a page at a time, of which the auditor chooses. */
function ComparedProducts({ run, view, earlierId }: { run: MarginRunView; view: MarginCompareView; earlierId: string }) {
    const words = useMarginWords();
    const { t, tData, number } = words;
    const apiUrl = useTenantApiUrl();
    const [which, setWhich] = useState<CompareWhich>('ALL');
    const first = useTenantSWR<MarginCompareView>(comparePath(run.id, earlierId, which), { keepPreviousData: false });
    const [more, setMore] = useState<{ which: CompareWhich; rows: ComparedProduct[]; nextAfter: string | null } | null>(null);
    const [reading, setReading] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const further = more?.which === which ? more : null;
    const rows = useMemo(() => [...(first.data?.products ?? []), ...(further?.rows ?? [])], [first.data, further]);
    const nextAfter = further ? further.nextAfter : (first.data?.nextAfter ?? null);
    const readMore = useCallback(async () => {
        if (nextAfter === null) return;
        setReading(true);
        setFailed(null);
        try {
            const page = await apiGet<MarginCompareView>(apiUrl(comparePath(run.id, earlierId, which, nextAfter)));
            setMore((was) => ({ which, rows: [...(was?.which === which ? was.rows : []), ...page.products], nextAfter: page.nextAfter }));
        } catch (err) {
            setFailed(extractMutationError(err, tData('loadFailed')));
        } finally {
            setReading(false);
        }
    }, [apiUrl, run.id, earlierId, which, nextAfter, tData]);
    const columns = useMemo(
        () =>
            createColumns<ComparedProduct>([
                {
                    id: 'product',
                    header: t('run.product'),
                    accessorFn: (r) => r.position,
                    cell: ({ row: { original: r } }) => (
                        <span className="block min-w-0 wrap-anywhere md:max-w-xs md:whitespace-normal">
                            <span className="block font-medium text-content-emphasis">{r.key}</span>
                            {r.name && <span className="block text-xs text-content-muted">{r.name}</span>}
                            <span className="block text-xs text-content-muted">{words.group(r.group)}</span>
                        </span>
                    ),
                },
                ...yearColumns<ComparedProduct>(words, run.list.currency),
            ]),
        [t, words, run.list.currency],
    );
    return (
        <section className="space-y-default" aria-labelledby="margin-compare-products-heading">
            <Heading level={3} id="margin-compare-products-heading">
                {t('run.products')}
            </Heading>
            <ToggleGroup size="sm" ariaLabel={t('compare.which')} options={COMPARE_WHICH.map((value) => ({ value, label: t(`compare.show.${value}`, { count: number(view.counts[COUNT_OF[value]]) }) }))} selected={which} selectAction={(next) => setWhich(next as CompareWhich)} />
            <DataTable
                data-testid="margin-compare-products-table"
                data={rows}
                columns={columns}
                getRowId={(r) => r.key}
                selectionEnabled={false}
                loading={!first.data && !first.error}
                error={first.error ? words.refusal(first.error) : undefined}
                resourceName={(plural) => t(plural ? 'resourcePlural' : 'resourceSingular')}
            />
            {failed && (
                <InlineNotice variant="error" id="margin-compare-products-failed">
                    {failed}
                </InlineNotice>
            )}
            {nextAfter !== null && (
                <Button variant="secondary" size="sm" onClick={() => void readMore()} loading={reading} disabled={reading} id="margin-compare-products-more">
                    {t('run.more')}
                </Button>
            )}
        </section>
    );
}

/** What the two years compare to, once an earlier margin is chosen. */
function Compared({ run, earlierId }: { run: MarginRunView; earlierId: string }) {
    const words = useMarginWords();
    const { t } = words;
    const { data: view, error } = useTenantSWR<MarginCompareView>(comparePath(run.id, earlierId, 'ALL'), { keepPreviousData: false });
    const groupRows = useMemo(() => view?.groups ?? [], [view]);
    const columns = useMemo(
        () =>
            createColumns<ComparedRow<string | null>>([
                { id: 'group', header: t('run.group'), accessorFn: (r) => r.key ?? '', cell: ({ row: { original: r } }) => <span className="wrap-anywhere">{words.group(r.key)}</span> },
                ...yearColumns<ComparedRow<string | null>>(words, run.list.currency),
            ]),
        [t, words, run.list.currency],
    );
    if (error)
        return (
            <InlineNotice variant="error" id="margin-compare-failed">
                {words.refusal(error)}
            </InlineNotice>
        );
    if (!view) return <p className="text-sm text-content-muted">{t('compare.reading')}</p>;
    return (
        <div className="space-y-section">
            <div className="space-y-compact text-sm text-content-muted">
                {view.converted && <p id="margin-compare-converted">{t('compare.converted', { from: view.converted.from, to: view.converted.to, rate: LEV_FOR_ONE_EURO })}</p>}
                <p>{t('compare.sharp', { points: view.sharpPoints })}</p>
            </div>
            <section className="space-y-default" aria-labelledby="margin-compare-whole-heading">
                <Heading level={3} id="margin-compare-whole-heading">
                    {t('run.figures')}
                </Heading>
                <dl className="grid grid-cols-1 gap-default md:grid-cols-3">
                    <div>
                        <dt className="text-xs text-content-muted">{t('compare.thisYear')}</dt>
                        <dd id="margin-compare-whole-later">
                            <YearCell row={view.whole} year="later" words={words} currency={run.list.currency} />
                        </dd>
                    </div>
                    <div>
                        <dt className="text-xs text-content-muted">{t('compare.earlierYear')}</dt>
                        <dd id="margin-compare-whole-earlier">
                            <YearCell row={view.whole} year="earlier" words={words} currency={run.list.currency} />
                        </dd>
                    </div>
                    <div>
                        <dt className="text-xs text-content-muted">{t('compare.move')}</dt>
                        <dd id="margin-compare-whole-move">
                            <MoveCell row={view.whole} words={words} />
                        </dd>
                    </div>
                </dl>
            </section>
            <section className="space-y-default" aria-labelledby="margin-compare-groups-heading">
                <Heading level={3} id="margin-compare-groups-heading">
                    {t('run.groups')}
                </Heading>
                {(view.otherGroups.later > 0 || view.otherGroups.earlier > 0) && <p className="text-sm text-content-muted">{t('compare.otherGroups', { later: view.otherGroups.later, earlier: view.otherGroups.earlier })}</p>}
                <DataTable data-testid="margin-compare-groups-table" data={groupRows} columns={columns} getRowId={(r) => (r.key === null ? '-' : `=${r.key}`)} selectionEnabled={false} resourceName={(plural) => t(plural ? 'run.groups' : 'run.group')} />
            </section>
            <ComparedProducts run={run} view={view} earlierId={earlierId} />
        </div>
    );
}

/** The margin beside one of an earlier audit of this client, chosen by the auditor. */
export function MarginCompare({ run }: { run: MarginRunView }) {
    const words = useMarginWords();
    const { t, day } = words;
    const { data, error } = useTenantSWR<{ choices: MarginCompareChoice[] }>(comparablePath(run.id), { keepPreviousData: false });
    const [earlierId, setEarlierId] = useState<string | null>(null);
    const options = useMemo<ComboboxOption[]>(
        () =>
            (data?.choices ?? []).map((choice) => ({
                value: choice.id,
                label: t('compare.choice', { audit: choice.audit.title, number: choice.number, day: day(choice.day) }),
                ...(choice.why ? { disabledTooltip: t('compare.currencyNot') } : {}),
            })),
        [data, t, day],
    );
    const chosen = options.find(({ value }) => value === earlierId) ?? null;
    return (
        <section className="space-y-default" aria-labelledby="margin-compare-heading" id="margin-compare">
            <Heading level={2} id="margin-compare-heading">
                {t('compare.title')}
            </Heading>
            <p className="text-sm text-content-muted">{t('compare.intro')}</p>
            {error ? (
                <InlineNotice variant="error" id="margin-compare-choices-failed">
                    {words.refusal(error)}
                </InlineNotice>
            ) : data && data.choices.length === 0 ? (
                <p className="text-sm text-content-muted" id="margin-compare-none">
                    {t('compare.none')}
                </p>
            ) : (
                <FormField label={t('compare.with')} className="w-full md:max-w-md">
                    <Combobox
                        id="margin-compare-with"
                        options={data ? options : undefined}
                        selected={chosen}
                        setSelected={(option) => setEarlierId(option?.value ?? null)}
                        placeholder={t('compare.choose')}
                        matchTriggerWidth
                        forceDropdown
                        hideSearch
                        {...wholeChoice(t('compare.with'), typeof chosen?.label === 'string' ? chosen.label : undefined)}
                        caret
                    />
                </FormField>
            )}
            {earlierId !== null && <Compared run={run} earlierId={earlierId} />}
        </section>
    );
}
