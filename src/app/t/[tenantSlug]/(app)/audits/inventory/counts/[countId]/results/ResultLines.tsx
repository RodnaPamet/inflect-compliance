'use client';

/** The lines of a count as they came out (Infleqt Audit 7b-2): the book, what was counted, the difference and what was decided of it. */
import { useMemo } from 'react';

import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { StatusBadge } from '@/components/ui/status-badge';
import { DataTable, createColumns } from '@/components/ui/table';
import { TableTitleButton } from '@/components/ui/table-title-cell';
import { Heading } from '@/components/ui/typography';
import type { ResultLine } from '@/app-layer/usecases/audit-inventory-count-results';
import { RESULT_GROUPS, howManyIn, linesOf, wayOf, type ResultGroup } from '@/lib/audit-inventory/result-groups';

import { wholeChoice } from '../../../../datasets/_components/dataset-ui';
import { useCountWords } from '../../_components/count-ui';

const SHOWN_AT_ONCE = 100;

/** What a line's difference is, or why it has none. */
export function DifferenceSaid({ line, currency }: { line: Pick<ResultLine, 'difference' | 'differenceValue' | 'why' | 'unit'>; currency: string | null }) {
    const { t, pieces, cents } = useCountWords();
    if (line.difference === null) return <span className="text-content-muted">{line.why === 'TO_COUNT' ? '—' : t(`results.notCompared.${line.why ?? 'NO_LIST'}`)}</span>;
    const way = wayOf(line.difference);
    if (way === 'NONE') return <span className="text-content-muted">{t('results.way.NONE')}</span>;
    return (
        <span className="tabular-nums">
            <span className="text-content-emphasis">
                {pieces(line.difference, line.unit)}, {t(`results.way.${way}`)}
            </span>
            {line.differenceValue !== null && <span className="block text-xs text-content-muted">{cents(line.differenceValue, currency)}</span>}
        </span>
    );
}

export function ResultLines({ lines, currency, hasBook, group, shown, onGroup, onMore, onOpen }: { lines: readonly ResultLine[]; currency: string | null; hasBook: boolean; group: ResultGroup; /** Pages of 100. */ shown: number; onGroup: (group: ResultGroup) => void; onMore: () => void; onOpen: (lineId: string) => void }) {
    const words = useCountWords();
    const { t, tInventory, number, pieces } = words;
    const its = useMemo(() => linesOf(group, lines), [group, lines]);
    const options = RESULT_GROUPS.map((value) => ({ value, count: howManyIn(value, lines) }))
        .filter(({ value, count }) => count > 0 || value === group || value === 'ALL')
        .map(({ value, count }) => ({ value, label: t(`results.group.${value}`, { count: number(count) }) }));
    const chosen = options.find(({ value }) => value === group) ?? null;
    const columns = useMemo(
        () =>
            createColumns<ResultLine>([
                {
                    id: 'name',
                    header: words.field('itemName'),
                    accessorFn: (l) => l.name ?? l.code ?? '',
                    cell: ({ row: { original: l } }) => (
                        <span className="block min-w-0 wrap-anywhere">
                            <TableTitleButton onClick={() => onOpen(l.id)}>{l.name ?? l.code}</TableTitleButton>
                            {l.name && l.code && <span className="block text-xs text-content-muted">{l.code}</span>}
                        </span>
                    ),
                },
                { id: 'place', header: words.field('warehouse'), accessorFn: (l) => l.place, cell: ({ row: { original: l } }) => <span className="wrap-anywhere text-content-muted">{words.place(l.place)}</span> },
                ...(hasBook ? [{ id: 'quantity', header: t('lines.bookQuantity'), accessorFn: (l: ResultLine) => l.bookQuantity ?? '', cell: ({ row: { original: l } }: { row: { original: ResultLine } }) => <span className="tabular-nums text-content-default">{l.bookQuantity === null ? '—' : pieces(l.bookQuantity, l.unit)}</span> }] : []),
                {
                    id: 'counted',
                    header: t('results.counted'),
                    accessorFn: (l) => l.counted ?? '',
                    cell: ({ row: { original: l } }) => <span className="tabular-nums text-content-default">{l.state === 'COUNTED' ? pieces(l.counted!, l.unit) : t(l.state === 'TO_COUNT' && l.askedAgain ? 'results.askedAgain' : `lineState.${l.state}`)}</span>,
                },
                { id: 'difference', header: t('results.difference'), accessorFn: (l) => l.difference ?? '', cell: ({ row: { original: l } }) => <DifferenceSaid line={l} currency={currency} /> },
                {
                    id: 'decision',
                    header: t('results.decisionColumn'),
                    accessorFn: (l) => l.decision ?? '',
                    cell: ({ row: { original: l } }) =>
                        l.decision === 'OUT_OF_DATE' ? (
                            <StatusBadge size="sm" variant="warning">
                                {t('results.outOfDate')}
                            </StatusBadge>
                        ) : l.decision === 'STANDS' ? (
                            <span className="text-content-default">{t(`results.decision.${l.decisions.at(-1)!.code}`)}</span>
                        ) : (
                            <span className="text-content-muted">{l.state === 'COUNTED' && l.difference !== null && l.difference !== '0' ? t('results.undecided') : '—'}</span>
                        ),
                },
            ]),
        [words, t, pieces, currency, hasBook, onOpen],
    );
    return (
        <section className="space-y-default" aria-labelledby="count-result-lines-heading" id="count-result-lines">
            <div className="flex flex-wrap items-end justify-between gap-default">
                <Heading level={2} id="count-result-lines-heading">
                    {t('results.lines')}
                </Heading>
                <FormField label={t('results.show')} className="w-full md:max-w-sm">
                    <Combobox id="count-result-group" options={options} selected={chosen} setSelected={(option) => option && onGroup(option.value as ResultGroup)} matchTriggerWidth forceDropdown hideSearch {...wholeChoice(t('results.show'), chosen?.label)} caret />
                </FormField>
            </div>
            <DataTable
                data-testid="count-results-table"
                data={its.slice(0, shown * SHOWN_AT_ONCE)}
                columns={columns}
                getRowId={(line) => line.id}
                onRowClick={(row) => onOpen(row.original.id)}
                selectionEnabled={false}
                resourceName={(plural) => tInventory(plural ? 'resourcePlural' : 'resourceSingular')}
                emptyState={<p className="p-default text-center text-sm text-content-muted">{t(lines.length === 0 ? 'lines.none' : group === 'DIFFERENCE' ? 'results.noDifference' : 'results.nothingHere')}</p>}
            />
            {its.length > shown * SHOWN_AT_ONCE && (
                <Button variant="secondary" size="sm" onClick={onMore}>
                    {t('enter.showMore', { count: number(its.length - shown * SHOWN_AT_ONCE) })}
                </Button>
            )}
        </section>
    );
}
