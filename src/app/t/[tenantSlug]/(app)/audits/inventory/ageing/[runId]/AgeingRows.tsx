'use client';

/** The items one ageing lists, the largest first (Infleqt Audit 7d). Its own file, as the valuation's, so the page's frame stays apart from the table's columns. */

import { useCallback, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { DataTable, createColumns } from '@/components/ui/table';
import { TableTitleButton } from '@/components/ui/table-title-cell';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import type { AgeingResultRow, AgeingRunView } from '@/app-layer/usecases/audit-inventory-ageing';
import { AGEING_FOUND, AGEING_OUTCOMES, type AgeingFound, type AgeingOutcome } from '@/lib/audit-inventory/ageing';
import { extractMutationError } from '@/lib/mutations';
import { wholeChoice } from '../../../datasets/_components/dataset-ui';
import { WHICH, type Which } from '../../valuation/_components/valuation-ui';
import { useResults } from '../../valuation/[runId]/use-run';
import { useAgeingWords, type AgeingWords } from '../_components/ageing-ui';
import { RunRaisedMark, useRunFollowUpActions, type RunRaise } from '../../_components/follow-ups';

const canBeDecided = (outcome: AgeingOutcome): outcome is AgeingFound => AGEING_FOUND.some((one) => one === outcome);
const WRAPS = 'block min-w-0 md:max-w-44 md:whitespace-normal wrap-anywhere';

function DecisionSaid({ row, currency, words }: { row: AgeingResultRow; currency: string | null; words: AgeingWords }) {
    const { t, cents } = words;
    const last = row.decisions.at(-1);
    if (!last) return <span className="text-content-muted">{t('lines.undecided')}</span>;
    const decision = t(`decision.${last.code}`);
    return <span className="text-content-default">{last.code !== 'ERROR' && last.explained !== last.about ? t('lines.partExplained', { decision, explained: cents(last.explained, currency), all: cents(last.about, currency) }) : decision}</span>;
}

export function Rows({ run, outcome, which, results, onShow, onOpen, raise }: { run: AgeingRunView; outcome: AgeingOutcome; which: Which; results: ReturnType<typeof useResults<AgeingResultRow>>; onShow: (outcome: AgeingOutcome, which: Which) => void; onOpen: (row: AgeingResultRow) => void; /** Given to whoever may raise a finding or ask the client. */ raise?: RunRaise }) {
    const words = useAgeingWords();
    const { t, tInventory, tData, number, day, cents, pieces, decimal } = words;
    const lineOf = useCallback((row: AgeingResultRow) => `${row.name ? `${row.name} (${row.code})` : row.code}: ${t(`outcome.${row.outcome}`)}${row.about === null ? '' : `, ${cents(row.about, run.list.currency)}`}`, [t, cents, run.list.currency]);
    const batchActions = useRunFollowUpActions<AgeingResultRow>(raise, lineOf);
    const { currency } = run.list;
    const options = AGEING_OUTCOMES.map((value) => ({ value, label: t('lines.group', { outcome: t(`outcome.${value}`), count: number(value === 'NOT_TESTED' ? run.figures.listed.NOT_TESTED : run.figures.found[value].items) }) }));
    const chosen = options.find(({ value }) => value === outcome) ?? null;
    const all = outcome === 'NOT_TESTED' ? run.figures.notTested.reduce((sum, { items }) => sum + items, 0) : run.figures.found[outcome].items;
    const listed = run.figures.listed[outcome];
    const columns = useMemo(
        () =>
            createColumns<AgeingResultRow>([
                {
                    id: 'name',
                    header: words.field('itemName'),
                    accessorFn: (row) => row.name ?? row.code,
                    cell: ({ row: { original: row } }) => (
                        <span className="block min-w-0 wrap-anywhere md:min-w-40 md:max-w-56 md:whitespace-normal md:[&_.truncate]:whitespace-normal">
                            <TableTitleButton onClick={() => onOpen(row)}>{row.name ?? row.code}</TableTitleButton>
                            {row.name && <span className="block text-xs text-content-muted">{row.code}</span>}
                            {row.signs.length > 0 && <span className="block text-xs text-content-warning">{row.signs.map((sign) => t(`sign.${sign}`)).join('. ')}</span>}
                            <RunRaisedMark raise={raise} row={row} />
                        </span>
                    ),
                },
                { id: 'quantity', header: t('lines.quantity'), accessorFn: (row) => row.quantity ?? '', cell: ({ row: { original: row } }) => <span className={`${WRAPS} tabular-nums`}>{row.quantity === null ? '—' : pieces(row.quantity, row.unit)}</span> },
                { id: 'value', header: t('lines.value'), accessorFn: (row) => row.value ?? '', cell: ({ row: { original: row } }) => <span className="tabular-nums text-content-default">{row.value === null ? '—' : cents(row.value, currency)}</span> },
                {
                    id: 'dates',
                    header: t(run.parameters.source.from === 'LIST' ? 'lines.listDate' : 'lines.dates'),
                    accessorFn: (row) => row.lastMovementOn ?? '',
                    cell: ({ row: { original: row } }) => (
                        <span className={`${WRAPS} tabular-nums text-content-default`}>
                            {run.parameters.source.from === 'MOVEMENTS' && <span className="block">{t('lines.lastOut', { day: row.lastOutOn ? day(row.lastOutOn) : t('item.never') })}</span>}
                            <span className="block text-xs text-content-muted">{t('lines.lastAny', { day: row.lastMovementOn ? day(row.lastMovementOn) : t('item.never') })}</span>
                        </span>
                    ),
                },
                ...(outcome === 'NOT_TESTED'
                    ? [{ id: 'why', header: t('lines.whyNot'), accessorFn: (row: AgeingResultRow) => row.whyNot ?? '', cell: ({ row: { original: row } }: { row: { original: AgeingResultRow } }) => <span className="block min-w-0 md:max-w-80 md:whitespace-normal">{row.whyNot ? t(`why.${row.whyNot}`) : '—'}</span> }]
                    : []),
                {
                    id: 'age',
                    header: t('lines.age'),
                    accessorFn: (row) => row.ageDays ?? -1,
                    cell: ({ row: { original: row } }) => (
                        <span className={`${WRAPS} tabular-nums text-content-emphasis`}>
                            {row.ageDays === null ? '—' : words.days(row.ageDays, row.ageAtLeast)}
                            {row.receivedSince && <span className="block text-xs text-content-muted">{t('lines.receivedSince', { received: pieces(row.receivedSince, row.unit) })}</span>}
                        </span>
                    ),
                },
                { id: 'years', header: t('lines.years'), accessorFn: (row) => row.yearsOfStock ?? '', cell: ({ row: { original: row } }) => <span className={`${WRAPS} tabular-nums`}>{row.yearsOfStock === null ? '—' : decimal(row.yearsOfStock)}</span> },
                ...(canBeDecided(outcome)
                    ? [{ id: 'decision', header: t('lines.decision'), accessorFn: (row: AgeingResultRow) => row.decisions.length, cell: ({ row: { original: row } }: { row: { original: AgeingResultRow } }) => <div className={WRAPS}><DecisionSaid row={row} currency={currency} words={words} /></div> }]
                    : []),
            ]),
        [words, t, outcome, currency, run.parameters.source.from, day, cents, pieces, decimal, onOpen, raise],
    );
    return (
        <section className="space-y-default" aria-labelledby="ageing-rows-heading" id="ageing-rows">
            <div className="flex flex-wrap items-end justify-between gap-default">
                <Heading level={2} id="ageing-rows-heading">
                    {t('lines.title')}
                </Heading>
                {canBeDecided(outcome) && all > 0 && (
                    <FormField label={t('lines.which')} className="max-md:w-full">
                        <ToggleGroup size="sm" ariaLabel={t('lines.which')} options={WHICH.map((value) => ({ value, label: t(`lines.decided.${value}`) }))} selected={which} selectAction={(next) => onShow(outcome, next as Which)} />
                    </FormField>
                )}
                <FormField label={t('lines.show')} className="w-full md:max-w-md">
                    <Combobox id="ageing-outcome" options={options} selected={chosen} setSelected={(option) => option && onShow(option.value as AgeingOutcome, 'ALL')} matchTriggerWidth forceDropdown hideSearch {...wholeChoice(t('lines.show'), chosen?.label)} caret />
                </FormField>
            </div>
            {listed > 0 && listed < all && (
                <p className="text-sm text-content-default" id="ageing-rows-cut">
                    {t('lines.cut', { listed: number(listed), all: number(all) })}
                </p>
            )}
            <DataTable
                data-testid="ageing-table"
                data={results.rows}
                columns={columns}
                getRowId={(row) => `${row.outcome}-${row.rank}`}
                onRowClick={(row) => onOpen(row.original)}
                selectionEnabled={raise !== undefined}
                batchActions={batchActions}
                loading={results.loading}
                error={results.error ? extractMutationError(results.error, tData('loadFailed')) : undefined}
                resourceName={(plural) => tInventory(plural ? 'resourcePlural' : 'resourceSingular')}
                emptyState={
                    <p className="p-default text-center text-sm text-content-muted" id="ageing-none-to-show">
                        {t(which === 'ALL' ? `lines.none.${outcome}` : `lines.none.${which}`)}
                    </p>
                }
            />
            {results.hasMore && (
                <Button variant="secondary" size="sm" onClick={() => void results.more()} loading={results.loadingMore} id="ageing-more">
                    {t('lines.more')}
                </Button>
            )}
            {results.moreFailed && (
                <p className="text-sm text-content-error" role="alert">
                    {t('lines.moreFailed')}
                </p>
            )}
        </section>
    );
}
