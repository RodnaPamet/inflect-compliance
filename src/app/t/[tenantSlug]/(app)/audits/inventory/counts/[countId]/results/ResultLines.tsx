'use client';

/** The lines of a count as they came out (Infleqt Audit 7b-2): the book, what was counted, the difference and what was decided of it. */
import { useCallback, useMemo } from 'react';

import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { DataTable, createColumns } from '@/components/ui/table';
import { TableTitleButton } from '@/components/ui/table-title-cell';
import { Heading } from '@/components/ui/typography';
import type { ResultLine } from '@/app-layer/usecases/audit-inventory-count-results';
import { isRaisableLine, type FollowUpKind } from '@/lib/audit-inventory/follow-ups';
import { RESULT_GROUPS, howManyIn, linesOf, wayOf, withoutSign, type ResultGroup } from '@/lib/audit-inventory/result-groups';

import { wholeChoice } from '../../../../datasets/_components/dataset-ui';
import { useCountWords } from '../../_components/count-ui';
import { RaisedMark, useFollowUpActions, type FollowUpAsk, type FollowUps } from '../../../_components/follow-ups';

const SHOWN_AT_ONCE = 100;
/** Every column is on a screen of 1280 px: what is said wraps, and only a number stands whole. */
const WRAPS = 'min-w-0 md:block md:max-w-44 md:whitespace-normal';

/** What a line's difference is, or why it has none. */
export function DifferenceSaid({ line, currency }: { line: Pick<ResultLine, 'state' | 'difference' | 'differenceValue' | 'why' | 'unit'>; currency: string | null }) {
    const { t, pieces, cents } = useCountWords();
    if (line.difference === null) return <span className="text-content-muted">{line.why === 'TO_COUNT' ? '—' : t(`results.notCompared.${line.why ?? 'NO_LIST'}`)}</span>;
    const way = wayOf(line.difference);
    if (way === 'NONE') return <span className="text-content-muted">{t('results.way.NONE')}</span>;
    return (
        <span className="tabular-nums">
            <span className="text-content-emphasis">
                {pieces(line.difference, line.unit)}, {t(line.state === 'NOT_COUNTED' ? 'results.way.MISSING' : `results.way.${way}`)}
            </span>
            {line.differenceValue !== null && <span className="block text-xs text-content-muted">{cents(line.differenceValue, currency)}</span>}
        </span>
    );
}

/** The last decision in a few words; how much it explains when that is not all of it. */
export function DecisionSaid({ line }: { line: ResultLine }) {
    const { t, decimal } = useCountWords();
    const last = line.decisions.at(-1);
    if (last && line.decision === 'OUT_OF_DATE' && line.state !== 'NOT_COUNTED') {
        return <span className="text-content-warning">{t('results.outOfDate')}</span>;
    }
    if (last && line.decision === 'STANDS') {
        const decision = t(`results.decision.${last.code}`);
        const isPart = last.code !== 'ERROR' && last.explained !== last.about;
        return <span className="text-content-default wrap-anywhere">{isPart ? t('results.partExplained', { decision, explained: decimal(withoutSign(last.explained)), all: decimal(withoutSign(last.about)) }) : decision}</span>;
    }
    if (line.state === 'NOT_COUNTED') return <span className="text-content-default">{t('results.checkIt')}</span>;
    return <span className="text-content-muted">{line.state === 'COUNTED' && line.difference !== null && line.difference !== '0' ? t('results.undecided') : '—'}</span>;
}

/** Why the list is empty. "No difference" is said only when every line was compared: nothing compared is nothing known. */
function NoneToShow({ lines, group, onGroup }: { lines: readonly ResultLine[]; group: ResultGroup; onGroup: (group: ResultGroup) => void }) {
    const { t, number } = useCountWords();
    const its = lines.filter(({ state }) => state !== 'WITHDRAWN');
    const compared = its.filter(({ difference }) => difference !== null).length;
    const others = (['NOT_COMPARED', 'TO_COUNT'] as const).find((one) => howManyIn(one, lines) > 0);
    const said =
        its.length === 0 ? t('lines.none')
            : group !== 'DIFFERENCE' ? t('results.nothingHere')
              : compared === its.length ? t('results.allTheSame')
                : compared === 0 ? t('results.noneCompared') : t('results.noneAmong', { compared: number(compared), all: number(its.length) });
    return (
        <div className="space-y-tight p-default text-center text-sm text-content-muted" id="count-none-to-show">
            <p>{said}</p>
            {group === 'DIFFERENCE' && others && (
                <Button variant="secondary" size="sm" onClick={() => onGroup(others)}>
                    {t('results.showOthers')}
                </Button>
            )}
        </div>
    );
}

/** What a finding or a request says of a line: the item and what the count found of it. */
function lineSaid(words: ReturnType<typeof useCountWords>, l: ResultLine, said: (key: string, values: Record<string, string>) => string): string {
    const item = l.name && l.code ? `${l.name} (${l.code})` : (l.name ?? l.code ?? '');
    if (l.state === 'NOT_COUNTED') return said('line.notCounted', { item });
    const [counted, difference] = [words.pieces(l.counted!, l.unit), words.pieces(l.difference!, l.unit)];
    return l.bookQuantity === null ? said('line.counted', { item, counted, difference }) : said('line.countedAgainstBook', { item, counted, book: words.pieces(l.bookQuantity, l.unit), difference });
}

export function ResultLines({ lines, currency, hasBook, group, shown, onGroup, onMore, onOpen, raise }: {
    lines: readonly ResultLine[];
    currency: string | null;
    hasBook: boolean;
    group: ResultGroup;
    /** Pages of 100. */
    shown: number;
    onGroup: (group: ResultGroup) => void;
    onMore: () => void;
    onOpen: (lineId: string) => void;
    /** Given to whoever may raise a finding or ask the client; else the lines cannot be chosen. */
    raise?: { countId: string; followUps: FollowUps; said: (key: string, values: Record<string, string>) => string; onAsk: (kind: FollowUpKind, ask: FollowUpAsk) => void };
}) {
    const words = useCountWords();
    const { t, tInventory, number, pieces } = words;
    const pick = useCallback(
        (chosen: ResultLine[], kind: FollowUpKind): FollowUpAsk | null => {
            if (!raise) return null;
            const rows = chosen
                .filter((l) => isRaisableLine(l) && !raise.followUps.of({ source: 'COUNT_LINE', countId: raise.countId, lineId: l.id }).some((one) => one.kind === kind))
                .map((l) => ({ lineId: l.id, line: lineSaid(words, l, raise.said) }));
            return { source: 'COUNT_LINE', countId: raise.countId, rows };
        },
        [raise, words],
    );
    const batchActions = useFollowUpActions<ResultLine>({ enabled: raise !== undefined, pick, onAsk: raise?.onAsk ?? (() => {}) });
    const its = useMemo(() => linesOf(group, lines), [group, lines]);
    const options = RESULT_GROUPS.map((value) => ({ value, count: howManyIn(value, lines) }))
        .filter(({ value, count }) => count > 0 || value === group || value === 'ALL' || value === 'DIFFERENCE')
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
                        <span className="block min-w-0 wrap-anywhere md:min-w-40 md:max-w-56 md:whitespace-normal md:[&_.truncate]:whitespace-normal">
                            <TableTitleButton onClick={() => onOpen(l.id)}>{l.name ?? l.code}</TableTitleButton>
                            {((l.name && l.code) || l.place) && <span className="block text-xs text-content-muted">{[l.name && l.code, l.place].filter(Boolean).join(', ')}</span>}
                            {raise && <RaisedMark raised={raise.followUps.of({ source: 'COUNT_LINE', countId: raise.countId, lineId: l.id })} />}
                        </span>
                    ),
                },
                ...(hasBook ? [{ id: 'quantity', header: t('results.inTheBooks'), accessorFn: (l: ResultLine) => l.bookQuantity ?? '', cell: ({ row: { original: l } }: { row: { original: ResultLine } }) => <span className="tabular-nums text-content-default">{l.bookQuantity === null ? '—' : pieces(l.bookQuantity, l.unit)}</span> }] : []),
                {
                    id: 'counted',
                    header: t('results.counted'),
                    accessorFn: (l) => l.counted ?? '',
                    cell: ({ row: { original: l } }) => <span className={`${WRAPS} tabular-nums text-content-default`}>{l.state === 'COUNTED' ? pieces(l.counted!, l.unit) : t(l.state === 'TO_COUNT' && l.askedAgain ? 'results.askedAgain' : `lineState.${l.state}`)}</span>,
                },
                { id: 'difference', header: t('results.difference'), accessorFn: (l) => l.difference ?? '', cell: ({ row: { original: l } }) => <div className={WRAPS}><DifferenceSaid line={l} currency={currency} /></div> },
                {
                    id: 'decision',
                    header: t('results.decisionColumn'),
                    accessorFn: (l) => l.decision ?? '',
                    cell: ({ row: { original: l } }) => <div className={WRAPS}><DecisionSaid line={l} /></div>,
                },
            ]),
        [words, t, pieces, currency, hasBook, onOpen, raise],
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
                selectionEnabled={raise !== undefined}
                batchActions={batchActions}
                resourceName={(plural) => tInventory(plural ? 'resourcePlural' : 'resourceSingular')}
                emptyState={<NoneToShow lines={lines} group={group} onGroup={onGroup} />}
            />
            {its.length > shown * SHOWN_AT_ONCE && (
                <Button variant="secondary" size="sm" onClick={onMore}>
                    {t('enter.showMore', { count: number(its.length - shown * SHOWN_AT_ONCE) })}
                </Button>
            )}
        </section>
    );
}
