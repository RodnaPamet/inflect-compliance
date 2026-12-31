'use client';

/** The lines one comparison lists, the largest difference first (Infleqt Audit 7e). Its own file, as the ageing's, so the page's frame stays apart from the table's columns. */

import { useCallback, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { DataTable, createColumns } from '@/components/ui/table';
import { TableTitleButton } from '@/components/ui/table-title-cell';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import type { ComparisonResultRow, ComparisonRunView } from '@/app-layer/usecases/audit-inventory-comparison';
import { COMPARISON_FOUND, COMPARISON_OUTCOMES, type ComparisonFound, type ComparisonOutcome } from '@/lib/audit-inventory/count-comparison';
import { extractMutationError } from '@/lib/mutations';
import { wholeChoice } from '../../../datasets/_components/dataset-ui';
import { WHICH, type Which } from '../../valuation/_components/valuation-ui';
import { useResults } from '../../valuation/[runId]/use-run';
import { useComparisonWords, type ComparisonWords } from '../_components/comparison-ui';
import { RunRaisedMark, useRunFollowUpActions, type RunRaise } from '../../_components/follow-ups';

export const canBeDecided = (outcome: ComparisonOutcome): outcome is ComparisonFound => COMPARISON_FOUND.some((one) => one === outcome);
const WRAPS = 'block min-w-0 md:max-w-44 md:whitespace-normal wrap-anywhere';

function DecisionSaid({ row, words }: { row: ComparisonResultRow; words: ComparisonWords }) {
    const { t, pieces } = words;
    const last = row.decisions.at(-1);
    if (!last) return <span className="text-content-muted">{t('lines.undecided')}</span>;
    const decision = t(`decision.${last.code}`);
    return <span className="text-content-default">{last.code !== 'ERROR' && last.explained !== last.about ? t('lines.partExplained', { decision, explained: pieces(last.explained, row.unit), all: pieces(last.about, row.unit) }) : decision}</span>;
}

/** How the counted number reached the list's day, in two short lines. */
export function RolledSaid({ row, words }: { row: ComparisonResultRow; words: ComparisonWords }) {
    const { t, day, pieces } = words;
    if (row.adjusted === null || row.edgeOn === null) return <span className="text-content-muted">—</span>;
    return (
        <span className={`${WRAPS} tabular-nums`}>
            <span className="block text-content-default">{t('lines.atEdge', { quantity: pieces(row.adjusted, row.unit), day: day(row.edgeOn) })}</span>
            {row.moved !== null && row.moved !== '0' && <span className="block text-xs text-content-muted">{t('lines.moved', { quantity: words.signed(row.moved, row.unit) })}</span>}
        </span>
    );
}

export function Rows({ run, outcome, which, results, onShow, onOpen, raise }: { run: ComparisonRunView; outcome: ComparisonOutcome; which: Which; results: ReturnType<typeof useResults<ComparisonResultRow>>; onShow: (outcome: ComparisonOutcome, which: Which) => void; onOpen: (row: ComparisonResultRow) => void; /** Given to whoever may raise a finding or ask the client. */ raise?: RunRaise }) {
    const words = useComparisonWords();
    const { t, tInventory, tData, number, cents, pieces } = words;
    const lineOf = useCallback((row: ComparisonResultRow) => `${row.name && row.code ? `${row.name} (${row.code})` : (row.name ?? row.code ?? '')}: ${t(`outcome.${row.outcome}`)}${row.about === null ? '' : `, ${pieces(row.about, row.unit)}`}`, [t, pieces]);
    const batchActions = useRunFollowUpActions<ComparisonResultRow>(raise, lineOf);
    const { currency } = run.list;
    const options = COMPARISON_OUTCOMES.map((value) => ({ value, label: t('lines.group', { outcome: t(`outcome.${value}`), count: number(run.figures.outcomes[value].lines) }) }));
    const chosen = options.find(({ value }) => value === outcome) ?? null;
    const all = run.figures.outcomes[outcome].lines;
    const columns = useMemo(
        () =>
            createColumns<ComparisonResultRow>([
                {
                    id: 'name',
                    header: words.field('itemName'),
                    accessorFn: (row) => row.name ?? row.code ?? '',
                    cell: ({ row: { original: row } }) => (
                        <span className="block min-w-0 wrap-anywhere md:min-w-40 md:max-w-56 md:whitespace-normal md:[&_.truncate]:whitespace-normal">
                            <TableTitleButton onClick={() => onOpen(row)}>{row.name ?? row.code ?? '—'}</TableTitleButton>
                            {row.name && row.code && <span className="block text-xs text-content-muted">{row.code}</span>}
                            <span className="block text-xs text-content-muted">{words.place(row.place)}</span>
                            <RunRaisedMark raise={raise} row={row} />
                        </span>
                    ),
                },
                { id: 'counted', header: t('lines.counted'), accessorFn: (row) => row.counted ?? '', cell: ({ row: { original: row } }) => <span className={`${WRAPS} tabular-nums`}>{row.counted === null ? '—' : pieces(row.counted, row.unit)}</span> },
                { id: 'rolled', header: t('lines.rolled'), accessorFn: (row) => row.atListDay ?? '', cell: ({ row: { original: row } }) => <RolledSaid row={row} words={words} /> },
                {
                    id: 'atListDay',
                    header: t('lines.atListDay'),
                    accessorFn: (row) => row.atListDay ?? '',
                    cell: ({ row: { original: row } }) => (
                        <span className={`${WRAPS} tabular-nums`}>
                            <span className="block text-content-emphasis">{row.atListDay === null ? '—' : pieces(row.atListDay, row.unit)}</span>
                            <span className="block text-xs text-content-muted">{t('lines.inList', { quantity: row.listQuantity === null ? '—' : pieces(row.listQuantity, row.unit) })}</span>
                        </span>
                    ),
                },
                ...(outcome === 'NOT_COMPARED'
                    ? [{ id: 'why', header: t('lines.whyNot'), accessorFn: (row: ComparisonResultRow) => row.whyNot ?? '', cell: ({ row: { original: row } }: { row: { original: ComparisonResultRow } }) => <span className="block min-w-0 md:max-w-80 md:whitespace-normal">{row.whyNot ? t(`why.${row.whyNot}`) : '—'}</span> }]
                    : [
                          {
                              id: 'difference',
                              header: t('lines.difference'),
                              accessorFn: (row: ComparisonResultRow) => row.difference ?? '',
                              cell: ({ row: { original: row } }: { row: { original: ComparisonResultRow } }) => (
                                  <span className={`${WRAPS} tabular-nums`}>
                                      <span className="block text-content-emphasis">{row.difference === null ? '—' : words.signed(row.difference, row.unit)}</span>
                                      <span className="block text-xs text-content-muted">{row.differenceValue === null ? t('lines.noValue') : cents(row.differenceValue, currency)}</span>
                                  </span>
                              ),
                          },
                      ]),
                ...(canBeDecided(outcome)
                    ? [{ id: 'decision', header: t('lines.decision'), accessorFn: (row: ComparisonResultRow) => row.decisions.length, cell: ({ row: { original: row } }: { row: { original: ComparisonResultRow } }) => <div className={WRAPS}><DecisionSaid row={row} words={words} /></div> }]
                    : []),
            ]),
        [words, t, outcome, currency, cents, pieces, onOpen, raise],
    );
    return (
        <section className="space-y-default" aria-labelledby="comparison-rows-heading" id="comparison-rows">
            <div className="flex flex-wrap items-end justify-between gap-default">
                <Heading level={2} id="comparison-rows-heading">
                    {t('lines.title')}
                </Heading>
                {canBeDecided(outcome) && all > 0 && (
                    <FormField label={t('lines.which')} className="max-md:w-full">
                        <ToggleGroup size="sm" ariaLabel={t('lines.which')} options={WHICH.map((value) => ({ value, label: t(`lines.decided.${value}`) }))} selected={which} selectAction={(next) => onShow(outcome, next as Which)} />
                    </FormField>
                )}
                <FormField label={t('lines.show')} className="w-full md:max-w-md">
                    <Combobox id="comparison-outcome" options={options} selected={chosen} setSelected={(option) => option && onShow(option.value as ComparisonOutcome, 'ALL')} matchTriggerWidth forceDropdown hideSearch {...wholeChoice(t('lines.show'), chosen?.label)} caret />
                </FormField>
            </div>
            <DataTable
                data-testid="comparison-table"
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
                    <p className="p-default text-center text-sm text-content-muted" id="comparison-none-to-show">
                        {t(which === 'ALL' ? `lines.none.${outcome}` : `lines.none.${which}`)}
                    </p>
                }
            />
            {results.hasMore && (
                <Button variant="secondary" size="sm" onClick={() => void results.more()} loading={results.loadingMore} id="comparison-more">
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
