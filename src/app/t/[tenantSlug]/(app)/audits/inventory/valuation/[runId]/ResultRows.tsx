'use client';

/** The listed items of one outcome (Infleqt Audit 7c), the largest first. What is not listed is still in the figures, and that is said. */
import { useCallback, useMemo } from 'react';

import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { DataTable, createColumns } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { TableTitleButton } from '@/components/ui/table-title-cell';
import { Heading } from '@/components/ui/typography';
import type { ResultRow, RunView } from '@/app-layer/usecases/audit-inventory-runs';
import { VALUATION_FOUND, VALUATION_OUTCOMES, foundOf, howManyOf, testedOf, type FoundOutcome, type ValuationOutcome } from '@/lib/audit-inventory/valuation';
import { foundSaid } from '@/lib/audit-inventory/valuation-words';
import { extractMutationError } from '@/lib/mutations';

import { wholeChoice } from '../../../datasets/_components/dataset-ui';
import { WHICH, useValuationWords, type Which } from '../_components/valuation-ui';
import { RunRaisedMark, useRunFollowUpActions, type RunRaise } from '../../_components/follow-ups';
import type { useResults } from './use-run';

/** Every column is on a screen of 1280 px: what is said wraps, and only a number stands whole. */
const WRAPS = 'block min-w-0 md:max-w-44 md:whitespace-normal wrap-anywhere';

const canBeDecided = (outcome: ValuationOutcome): outcome is FoundOutcome => VALUATION_FOUND.some((one) => one === outcome);
/** Which outcomes this run can have at all. */
const askedFor = ({ figures: { selling, purchases, arithmetic } }: RunView): ValuationOutcome[] =>
    VALUATION_OUTCOMES.filter((outcome) => ({ ABOVE_SELLING_PRICE: selling !== null, ABOVE_LAST_PURCHASE: purchases !== null, DOES_NOT_MULTIPLY: arithmetic !== null, MARKED: true, NOT_TESTED: selling !== null || purchases !== null, NOT_COMPARED_WITH_PURCHASE: selling !== null && purchases !== null })[outcome]);
/** What the page opens with: the first that has something in it. */
export const firstOutcome = (run: RunView): ValuationOutcome => {
    const asked = askedFor(run);
    return asked.find((outcome) => howManyOf(run.figures, outcome) > 0) ?? asked[0] ?? 'DOES_NOT_MULTIPLY';
};

/** The last decision in a few words; how much it explains when that is not all of it. */
function DecisionSaid({ row, currency }: { row: ResultRow; currency: string | null }) {
    const { t, amount } = useValuationWords();
    const last = row.decisions.at(-1);
    if (!last) return <span className="text-content-muted">{t('lines.undecided')}</span>;
    const decision = t(`decision.${last.code}`);
    return <span className="text-content-default">{last.code !== 'ERROR' && last.explained !== last.about ? t('lines.partExplained', { decision, explained: amount(last.explained, currency), all: amount(last.about, currency) }) : decision}</span>;
}

/** "None" is said only of what was tested, and with how much that was. */
function NoneToShow({ run, outcome, which }: { run: RunView; outcome: ValuationOutcome; which: Which }) {
    const { t, said } = useValuationWords();
    const none = !canBeDecided(outcome) ? t(`lines.none.${outcome}`) : which === 'ALL' || howManyOf(run.figures, outcome) === 0 ? foundSaid(outcome, testedOf(run.figures), foundOf(run.figures, outcome), said(run.list.currency)) : t(`lines.none.${which}`);
    return (
        <p className="p-default text-center text-sm text-content-muted" id="valuation-none-to-show">
            {none}
        </p>
    );
}

export function ResultRows({ run, outcome, which, results, onShow, onOpen, raise }: { run: RunView; outcome: ValuationOutcome; which: Which; results: ReturnType<typeof useResults<ResultRow>>; onShow: (outcome: ValuationOutcome, which: Which) => void; onOpen: (row: ResultRow) => void; /** Given to whoever may raise a finding or ask the client. */ raise?: RunRaise }) {
    const words = useValuationWords();
    const { t, tInventory, tData, number, money, day, amount, pieces } = words;
    const { currency } = run.list;
    const lineOf = useCallback((row: ResultRow) => `${row.name && row.code ? `${row.name} (${row.code})` : (row.name ?? row.code)}: ${t(`outcome.${row.outcome}`)}${row.about === null ? '' : `, ${row.outcome === 'DOES_NOT_MULTIPLY' ? words.cents(row.about, currency) : amount(row.about, currency)}`}`, [words, t, currency, amount]);
    const batchActions = useRunFollowUpActions<ResultRow>(raise, lineOf);
    const options = askedFor(run).map((value) => ({ value, label: t('lines.group', { outcome: t(`outcome.${value}`), count: number(howManyOf(run.figures, value)) }) }));
    const chosen = options.find(({ value }) => value === outcome) ?? null;
    const all = howManyOf(run.figures, outcome);
    const listed = run.figures.listed[outcome];
    const columns = useMemo(() => {
        const whyOf = (row: ResultRow) => (run.parameters.selling === null || outcome === 'NOT_COMPARED_WITH_PURCHASE' ? row.purchaseWhyNot : row.sellingWhyNot);
        const each = (id: string, header: string, of: (row: ResultRow) => string | null, under?: (row: ResultRow) => string | null) => ({
            id,
            header,
            accessorFn: (row: ResultRow) => of(row) ?? '',
            cell: ({ row: { original: row } }: { row: { original: ResultRow } }) => {
                const value = of(row);
                const note = under?.(row);
                return (
                    <span className={`${WRAPS} tabular-nums text-content-default`}>
                        {value === null ? '—' : money(value, null)}
                        {note && <span className="block text-xs text-content-muted">{note}</span>}
                    </span>
                );
            },
        });
        const whole = { id: 'value', header: t('lines.value'), accessorFn: (row: ResultRow) => row.value ?? '', cell: ({ row: { original: row } }: { row: { original: ResultRow } }) => <span className="tabular-nums text-content-default">{row.value === null ? '—' : words.cents(row.value, currency)}</span> };
        const difference = {
            id: 'difference',
            header: t(outcome === 'DOES_NOT_MULTIPLY' ? 'lines.offBy' : 'lines.difference'),
            accessorFn: (row: ResultRow) => row.about ?? '',
            cell: ({ row: { original: row } }: { row: { original: ResultRow } }) => <span className="tabular-nums text-content-emphasis">{row.about === null ? '—' : outcome === 'DOES_NOT_MULTIPLY' ? words.cents(row.about, currency) : amount(row.about, currency)}</span>,
        };
        return createColumns<ResultRow>([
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
            { id: 'quantity', header: t('lines.quantity'), accessorFn: (row) => row.quantity ?? '', cell: ({ row: { original: row } }) => <span className={`${WRAPS} tabular-nums text-content-default`}>{row.quantity === null ? '—' : pieces(row.quantity, row.unit)}</span> },
            ...(outcome === 'ABOVE_SELLING_PRICE' ? [each('carried', t('lines.carriedEach'), (row) => row.valueEach), each('sold', t('lines.soldEach'), (row) => row.realisableEach), difference] : []),
            ...(outcome === 'ABOVE_LAST_PURCHASE' ? [each('carried', t('lines.carriedEach'), (row) => row.valueEach), each('cost', t('lines.costEach'), (row) => row.purchaseCost, (row) => row.purchaseOn && day(row.purchaseOn)), difference] : []),
            ...(outcome === 'DOES_NOT_MULTIPLY' ? [whole, difference] : []),
            ...(outcome === 'MARKED' ? [whole] : []),
            ...(outcome === 'NOT_TESTED' || outcome === 'NOT_COMPARED_WITH_PURCHASE'
                ? [
                      whole,
                      {
                          id: 'why',
                          header: t(outcome === 'NOT_TESTED' ? 'lines.whyNot' : 'lines.whyNotCompared'),
                          accessorFn: (row: ResultRow) => whyOf(row) ?? '',
                          cell: ({ row: { original: row } }: { row: { original: ResultRow } }) => <span className="block min-w-0 text-content-default md:max-w-80 md:whitespace-normal">{t(`why.${whyOf(row) ?? 'COST_INCOMPLETE'}`)}</span>,
                      },
                  ]
                : []),
            ...(canBeDecided(outcome)
                ? [{ id: 'decision', header: t('lines.decision'), accessorFn: (row: ResultRow) => row.decisions.length, cell: ({ row: { original: row } }: { row: { original: ResultRow } }) => <div className={WRAPS}><DecisionSaid row={row} currency={currency} /></div> }]
                : []),
        ]);
    }, [words, t, outcome, currency, run.parameters.selling, money, day, amount, pieces, onOpen, raise]);
    return (
        <section className="space-y-default" aria-labelledby="valuation-rows-heading" id="valuation-rows">
            <div className="flex flex-wrap items-end justify-between gap-default">
                <Heading level={2} id="valuation-rows-heading">
                    {t('lines.title')}
                </Heading>
                {canBeDecided(outcome) && all > 0 && (
                    <FormField label={t('lines.which')} className="max-md:w-full">
                        <ToggleGroup size="sm" ariaLabel={t('lines.which')} options={WHICH.map((value) => ({ value, label: t(`lines.decided.${value}`) }))} selected={which} selectAction={(next) => onShow(outcome, next as Which)} />
                    </FormField>
                )}
                <FormField label={t('lines.show')} className="w-full md:max-w-md">
                    <Combobox id="valuation-outcome" options={options} selected={chosen} setSelected={(option) => option && onShow(option.value as ValuationOutcome, 'ALL')} matchTriggerWidth forceDropdown hideSearch {...wholeChoice(t('lines.show'), chosen?.label)} caret />
                </FormField>
            </div>
            {listed > 0 && listed < all && (
                <p className="text-sm text-content-default" id="valuation-rows-cut">
                    {t('lines.cut', { listed: number(listed), all: number(all) })}
                </p>
            )}
            <DataTable
                data-testid="valuation-table"
                data={results.rows}
                columns={columns}
                getRowId={(row) => `${row.outcome}-${row.rank}`}
                onRowClick={(row) => onOpen(row.original)}
                selectionEnabled={raise !== undefined}
                batchActions={batchActions}
                loading={results.loading}
                error={results.error ? extractMutationError(results.error, tData('loadFailed')) : undefined}
                resourceName={(plural) => tInventory(plural ? 'resourcePlural' : 'resourceSingular')}
                emptyState={<NoneToShow run={run} outcome={outcome} which={which} />}
            />
            {results.hasMore && (
                <Button variant="secondary" size="sm" onClick={() => void results.more()} loading={results.loadingMore} id="valuation-more">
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
