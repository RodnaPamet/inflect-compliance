'use client';

/**
 * WHAT A MARGIN FOUND (Infleqt Audit 8b): products with a loss, lines sold below their own
 * cost, thin margins and sharp moves, each with its shortfall; what the auditor decides of
 * each, one at a time beside the list; and what they conclude, in their own words. The
 * thresholds are the auditor's, and so is the judgement: the program concludes nothing.
 */
import { useCallback, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { KPIStat } from '@/components/ui/metric';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { DataTable, createColumns } from '@/components/ui/table';
import { TableTitleButton } from '@/components/ui/table-title-cell';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import type { MarginResultRow, MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';
import { MARGIN_DECISION_CODES, MARGIN_FOUND, type MarginDecisionCode, type MarginFound } from '@/lib/audit-inventory/margin';
import { DECISION_NOTE_MAX } from '@/lib/audit-inventory/results';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';
import { extractMutationError } from '@/lib/mutations';

import { wholeChoice } from '../../datasets/_components/dataset-ui';
import { RunFollowUpDialog, RunRaisedMark, useRunFollowUpActions, useRunFollowUps, type RunRaise } from '../../inventory/_components/follow-ups';
import { itemsOfPath, WHICH, type Which } from '../../inventory/valuation/_components/valuation-ui';
import { useResults, useRunAct } from '../../inventory/valuation/[runId]/use-run';
import { useMarginWords, type MarginWords } from '../_components/margin-ui';
import { MarginConclusion } from './MarginConclusion';

export interface MarginAt {
    run: MarginRunView;
    onRun: (next: MarginRunView) => void;
    readAgain: () => void;
}

const WRAPS = 'block min-w-0 md:max-w-56 md:whitespace-normal wrap-anywhere';
const NONE_FOUND = { items: 0, kept: 0, shortfall: '0' };
const foundOf = (run: MarginRunView, outcome: MarginFound) => run.figures.found?.[outcome] ?? NONE_FOUND;

/** What the row shows beside its shortfall, in one sentence. */
export function exceptionSaid(row: MarginResultRow, run: MarginRunView, words: MarginWords): string {
    const { t, number } = words;
    switch (row.outcome) {
        case 'BELOW_COST':
            return t('found.said.BELOW_COST', { count: row.belowCostLines ?? 0, lines: number(row.belowCostLines ?? 0), all: number(row.lines) });
        case 'SHARP_MOVE': {
            const at = (startOn: string | null) => row.periods.find((cell) => cell.startOn === startOn);
            const [before, after] = [at(row.movedFromOn), at(row.movedToOn)];
            return t('found.said.SHARP_MOVE', {
                from: words.periodName(row.movedFromOn!, run.parameters.period),
                to: words.periodName(row.movedToOn!, run.parameters.period),
                before: before ? words.percent(before) : '—',
                after: after ? words.percent(after) : '—',
            });
        }
        default:
            return t('found.said.rate', { percent: words.percent(row) });
    }
}

function Found({ run, onShow }: { run: MarginRunView; onShow: (outcome: MarginFound) => void }) {
    const words = useMarginWords();
    const { t, number, cents } = words;
    const thresholds = run.parameters.thresholds;
    if (!thresholds) return null;
    return (
        <section className="space-y-default" aria-labelledby="margin-found-heading" id="margin-found">
            <Heading level={2} id="margin-found-heading">
                {t('found.title')}
            </Heading>
            <p className="text-sm text-content-muted">
                {t('found.thresholds', { thin: words.decimal(thresholds.thinPercent), sharp: words.decimal(thresholds.sharpPoints) })} {t('yours')}
            </p>
            <div className="grid grid-cols-1 gap-default md:grid-cols-4">
                {MARGIN_FOUND.map((outcome) => {
                    const found = foundOf(run, outcome);
                    return (
                        <ShadedRow key={outcome} className="space-y-tight" id={`margin-found-${outcome}`}>
                            <KPIStat label={t(`outcome.${outcome}`)} value={number(found.items)} description={found.items > 0 ? t('found.shortfall', { amount: cents(found.shortfall, run.list.currency) }) : t(`outcomeHint.${outcome}`)} />
                            {found.items > 0 && (
                                <Button variant="ghost" size="sm" onClick={() => onShow(outcome)}>
                                    {t('found.show')}
                                </Button>
                            )}
                        </ShadedRow>
                    );
                })}
            </div>
        </section>
    );
}

function DecisionSaid({ row, currency, words }: { row: MarginResultRow; currency: string | null; words: MarginWords }) {
    const { t, cents } = words;
    const last = row.decisions.at(-1);
    if (!last) return <span className="text-content-muted">{t('exceptions.undecided')}</span>;
    const decision = t(`decision.${last.code}`);
    return <span className="text-content-default">{last.code !== 'ERROR' && last.explained !== last.about ? t('exceptions.partExplained', { decision, explained: cents(last.explained, currency), all: cents(last.about, currency) }) : decision}</span>;
}

function ExceptionRows({ run, outcome, which, results, onShow, onOpen, raise }: { run: MarginRunView; outcome: MarginFound; which: Which; results: ReturnType<typeof useResults<MarginResultRow>>; onShow: (outcome: MarginFound, which: Which) => void; onOpen: (row: MarginResultRow) => void; raise?: RunRaise }) {
    const words = useMarginWords();
    const { t, tData, number, cents } = words;
    const { currency } = run.list;
    const lineOf = useCallback((row: MarginResultRow) => `${row.name ? `${row.name} (${row.code})` : row.code}: ${t(`outcome.${row.outcome}`)}${row.shortfall === null ? '' : `, ${cents(row.shortfall, currency)}`}`, [t, cents, currency]);
    const batchActions = useRunFollowUpActions<MarginResultRow>(raise, lineOf);
    const options = MARGIN_FOUND.map((value) => ({ value, label: t('exceptions.group', { outcome: t(`outcome.${value}`), count: number(foundOf(run, value).items) }) }));
    const chosen = options.find(({ value }) => value === outcome) ?? null;
    const { items: all, kept } = foundOf(run, outcome);
    const columns = useMemo(
        () =>
            createColumns<MarginResultRow>([
                {
                    id: 'product',
                    header: t('run.product'),
                    accessorFn: (row) => row.name ?? row.code,
                    cell: ({ row: { original: row } }) => (
                        <span className={WRAPS}>
                            <TableTitleButton onClick={() => onOpen(row)}>{row.name ?? row.code}</TableTitleButton>
                            {row.name && <span className="block text-xs text-content-muted">{row.code}</span>}
                            <span className="block text-xs text-content-muted">{words.group(row.group)}</span>
                            <RunRaisedMark raise={raise} row={row} />
                        </span>
                    ),
                },
                { id: 'revenue', header: t('run.revenue'), accessorFn: (row) => Number(row.revenue), cell: ({ row: { original: row } }) => <span className="tabular-nums">{cents(row.revenue, currency)}</span> },
                { id: 'said', header: t('exceptions.what'), accessorFn: (row) => row.rank, cell: ({ row: { original: row } }) => <span className={`${WRAPS} text-content-default`}>{exceptionSaid(row, run, words)}</span> },
                { id: 'shortfall', header: t('exceptions.shortfall'), accessorFn: (row) => Number(row.shortfall), cell: ({ row: { original: row } }) => <span className="tabular-nums text-content-emphasis">{row.shortfall === null ? '—' : cents(row.shortfall, currency)}</span> },
                { id: 'decision', header: t('exceptions.decision'), accessorFn: (row) => row.decisions.length, cell: ({ row: { original: row } }) => <div className={WRAPS}><DecisionSaid row={row} currency={currency} words={words} /></div> },
            ]),
        [t, words, cents, currency, run, onOpen, raise],
    );
    return (
        <section className="space-y-default" aria-labelledby="margin-exceptions-heading" id="margin-exceptions">
            <div className="flex flex-wrap items-end justify-between gap-default">
                <Heading level={2} id="margin-exceptions-heading">
                    {t('exceptions.title')}
                </Heading>
                {all > 0 && (
                    <FormField label={t('exceptions.which')} className="max-md:w-full">
                        <ToggleGroup size="sm" ariaLabel={t('exceptions.which')} options={WHICH.map((value) => ({ value, label: t(`exceptions.decided.${value}`) }))} selected={which} selectAction={(next) => onShow(outcome, next as Which)} />
                    </FormField>
                )}
                <FormField label={t('exceptions.show')} className="w-full md:max-w-md">
                    <Combobox id="margin-outcome" options={options} selected={chosen} setSelected={(option) => option && onShow(option.value as MarginFound, 'ALL')} matchTriggerWidth forceDropdown hideSearch {...wholeChoice(t('exceptions.show'), chosen?.label)} caret />
                </FormField>
            </div>
            <p className="text-sm text-content-muted">{t(`outcomeHint.${outcome}`)}</p>
            {kept > 0 && kept < all && (
                <p className="text-sm text-content-default" id="margin-exceptions-cut">
                    {t('exceptions.cut', { listed: number(kept), all: number(all) })}
                </p>
            )}
            <DataTable
                data-testid="margin-exceptions-table"
                data={results.rows}
                columns={columns}
                getRowId={(row) => `${row.outcome}-${row.rank}`}
                onRowClick={(row) => onOpen(row.original)}
                selectionEnabled={raise !== undefined}
                batchActions={batchActions}
                loading={results.loading}
                error={results.error ? extractMutationError(results.error, tData('loadFailed')) : undefined}
                resourceName={(plural) => t(plural ? 'resourcePlural' : 'resourceSingular')}
                emptyState={
                    <p className="p-default text-center text-sm text-content-muted" id="margin-exceptions-none">
                        {t(which === 'ALL' ? 'exceptions.none.ALL' : `exceptions.none.${which}`)}
                    </p>
                }
            />
            {results.hasMore && (
                <Button variant="secondary" size="sm" onClick={() => void results.more()} loading={results.loadingMore} id="margin-exceptions-more">
                    {t('run.more')}
                </Button>
            )}
            {results.moreFailed && (
                <p className="text-sm text-content-error" role="alert">
                    {t('exceptions.moreFailed')}
                </p>
            )}
        </section>
    );
}

type Field = 'code' | 'explained' | 'note';
const REFUSED_AT: Record<string, Field> = { CODE_NEEDED: 'code', EXPLAINED_NEEDED: 'explained', EXPLAINED_TOO_MUCH: 'explained', AMOUNT_INVALID: 'explained', NOTE_NEEDED: 'note' };

function DecisionForm({ row, at, onDecided, onTouched }: { row: MarginResultRow; at: MarginAt; onDecided: (row: MarginResultRow) => void; onTouched: (touched: boolean) => void }) {
    const words = useMarginWords();
    const { t, tCount, tData, cents } = words;
    const { act, busy, error, clear } = useRunAct({ run: at.run, readAgain: at.readAgain, refusal: words.refusal });
    const { run } = at;
    const { currency } = run.list;
    const [read, setRead] = useState(row.decisions.length);
    const [code, setCode] = useState<MarginDecisionCode | null>(null);
    const [part, setPart] = useState(false);
    const [explained, setExplained] = useState('');
    const [note, setNote] = useState('');
    const [missing, setMissing] = useState<Field | null>(null);
    const [touched, setTouched] = useState(false);
    useUnsavedChangesWarning(touched && !busy);
    useUnsavedNavigationGuard(touched && !busy, tCount('enter.leaveConfirm'));
    const touch = () => {
        setTouched(true);
        setMissing(null);
        clear();
        onTouched(true);
    };
    const about = row.shortfall!;
    const all = cents(about, currency);
    const theirs = row.decisions.length > read ? row.decisions.at(-1) : undefined;
    const ended = row.canDecide && run.can.record ? null : t(run.closed ? 'refused.AUDIT_CLOSED' : run.setAside ? 'refused.RUN_SET_ASIDE' : 'refused.NOT_FIELDWORK');
    const changed = !busy && (ended !== null || theirs !== undefined);
    const refusedAt = error?.reason ? REFUSED_AT[error.reason] : undefined;
    const errorAt = (which: Field, said: string) => (missing === which ? said : refusedAt === which ? error!.text : undefined);

    async function save() {
        const lacks: Field | null = code === null ? 'code' : code !== 'ERROR' && part && explained.trim() === '' ? 'explained' : note.trim() === '' ? 'note' : null;
        setMissing(lacks);
        if (lacks) return;
        // What is explained is typed without a sign; the whole is sent as the shortfall is.
        const whole = about.startsWith('-') ? about.slice(1) : about;
        const done = await act<{ row: MarginResultRow; run: MarginRunView }>('decisions', { outcome: row.outcome, rank: row.rank, after: read, code, explained: code === 'ERROR' ? null : part ? explained.trim() : whole, note: note.trim() });
        if (done === null) return;
        at.onRun(done.run);
        onTouched(false);
        onDecided(done.row);
    }
    return (
        <form
            className="space-y-default"
            id="margin-decision-form"
            noValidate
            onSubmit={(e) => {
                e.preventDefault();
                void save();
            }}
        >
            <FormField label={t('decide.whatIsIt', { amount: all })} required error={errorAt('code', tCount('results.chooseOne'))}>
                <RadioGroup id="margin-decision-code" aria-label={t('exceptions.decision')} value={code ?? ''} onValueChange={(next) => (touch(), setCode(next as MarginDecisionCode))} className="gap-0">
                    {MARGIN_DECISION_CODES.map((one) => (
                        <label key={one} htmlFor={`margin-decision-${one}`} className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                            <RadioGroupItem value={one} id={`margin-decision-${one}`} />
                            <span className="min-w-0">
                                {t(`decision.${one}`)}
                                <span className="block text-xs text-content-muted">{t(`decisionHint.${one}`)}</span>
                            </span>
                        </label>
                    ))}
                </RadioGroup>
            </FormField>
            {code !== null && code !== 'ERROR' && (
                <>
                    <FormField label={t('decide.howMuch')} description={t('decide.howMuchHint')}>
                        <ToggleGroup
                            size="sm"
                            ariaLabel={t('decide.howMuch')}
                            options={[
                                { value: 'ALL', label: t('decide.all', { amount: all }) },
                                { value: 'PART', label: t('decide.part') },
                            ]}
                            selected={part ? 'PART' : 'ALL'}
                            selectAction={(next) => (touch(), setPart(next === 'PART'))}
                        />
                    </FormField>
                    {part && (
                        <FormField label={t('decide.inAmount', { currency: currency ?? '' })} required error={errorAt('explained', t('refused.EXPLAINED_NEEDED'))}>
                            <Input id="margin-decision-explained" inputMode="decimal" autoComplete="off" value={explained} onChange={(e) => (touch(), setExplained(e.target.value))} />
                        </FormField>
                    )}
                </>
            )}
            <FormField label={tCount('results.how')} description={t('decide.noteHint')} required error={errorAt('note', tCount('results.noteNeeded'))}>
                <Textarea id="margin-decision-note" rows={3} maxLength={DECISION_NOTE_MAX} value={note} onChange={(e) => (touch(), setNote(e.target.value))} />
            </FormField>
            {error && !changed && !(refusedAt && (refusedAt !== 'explained' || part)) && (
                <InlineNotice variant="error" id="margin-decision-error">
                    {error.text}
                </InlineNotice>
            )}
            {changed && (
                <InlineNotice variant="warning" id="margin-decision-changed">
                    <div className="space-y-tight">
                        {ended !== null ? (
                            <p>
                                {ended} {t('decide.typedStays')}
                            </p>
                        ) : (
                            <>
                                <p>{t('decide.decidedWhile', { name: theirs!.by.name ?? tData('someone'), decision: t(`decision.${theirs!.code}`) })}</p>
                                <p className="whitespace-pre-line wrap-anywhere">{theirs!.note}</p>
                                <Button variant="secondary" size="sm" onClick={() => (clear(), setRead(row.decisions.length))} id="margin-decision-read">
                                    {tCount('results.decideAllTheSame')}
                                </Button>
                            </>
                        )}
                    </div>
                </InlineNotice>
            )}
            <Button type="submit" variant="primary" loading={busy} disabled={busy || changed} id="margin-decision-save">
                {tCount('results.decide')}
            </Button>
        </form>
    );
}

export interface OpenException {
    outcome: MarginFound;
    rank: number;
}

function ExceptionSheet({ open, listed, at, onDecided, onClose }: { open: OpenException; listed: MarginResultRow | undefined; at: MarginAt; onDecided: (row: MarginResultRow) => void; onClose: () => void }) {
    const words = useMarginWords();
    const { t, tCount, tData, moment, cents, pieces } = words;
    const { run } = at;
    const { currency } = run.list;
    // An exception opened from the address, not yet among those read beside it.
    const alone = useTenantSWR<{ rows: MarginResultRow[] }>(listed ? null : itemsOfPath(run.id, open.outcome, 'ALL', String(open.rank - 1)), { keepPreviousData: false });
    const row = listed ?? alone.data?.rows.find((one) => one.rank === open.rank);
    const [touched, setTouched] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const name = row ? (row.name ?? row.code) : t('title');
    const last = row?.decisions.at(-1);
    return (
        <Sheet open onOpenChange={(next) => !next && (touched ? setLeaving(true) : onClose())} size="lg" title={name}>
            <Sheet.Header title={name} description={row?.name ? row.code : undefined} />
            <Sheet.Body tabIndex={0} role="region" aria-label={name}>
                {!row && !alone.error && <Skeleton className="h-48" />}
                {!row && alone.error && <p className="text-sm text-content-error">{t('item.gone')}</p>}
                {row && (
                    <div className="space-y-section" id="margin-exception">
                        <dl className="grid grid-cols-2 gap-default text-sm">
                            <div>
                                <dt className="text-content-muted">{t('run.quantity')}</dt>
                                <dd className="tabular-nums text-content-emphasis">{pieces(row.quantity, row.unit)}</dd>
                            </div>
                            <div>
                                <dt className="text-content-muted">{t('run.group')}</dt>
                                <dd className="text-content-default wrap-anywhere">{words.group(row.group)}</dd>
                            </div>
                            <div>
                                <dt className="text-content-muted">{t('run.revenue')}</dt>
                                <dd className="tabular-nums text-content-emphasis">{cents(row.revenue, currency)}</dd>
                            </div>
                            <div>
                                <dt className="text-content-muted">{t('run.cost')}</dt>
                                <dd className="tabular-nums text-content-emphasis">{cents(row.cost, currency)}</dd>
                            </div>
                            <div>
                                <dt className="text-content-muted">{t('run.margin')}</dt>
                                <dd className="tabular-nums text-content-emphasis">{row.margin === null ? '—' : cents(row.margin, currency)}</dd>
                            </div>
                            <div>
                                <dt className="text-content-muted">{t('run.marginPercent')}</dt>
                                <dd className="tabular-nums text-content-emphasis">{words.percent(row)}</dd>
                            </div>
                        </dl>
                        <div className="space-y-1 text-sm text-content-default" id="margin-exception-said">
                            <p className="text-content-emphasis">{t(`outcome.${row.outcome}`)}</p>
                            <p>{exceptionSaid(row, run, words)}</p>
                            <p>{t(`shortfallSaid.${row.outcome}`, { amount: cents(row.shortfall ?? '0', currency) })}</p>
                            {row.purchaseCostedLines > 0 && <p className="text-xs text-content-muted">{t('run.fromPurchases', { count: row.purchaseCostedLines })}</p>}
                        </div>
                        <ul className="space-y-0.5 text-xs text-content-muted tabular-nums" id="margin-exception-periods">
                            {row.periods.map((cell) => (
                                <li key={cell.startOn}>
                                    {words.periodName(cell.startOn, run.parameters.period)}: {cents(cell.revenue, currency)} · {words.percent(cell)}
                                </li>
                            ))}
                        </ul>
                        {row.decisions.length > 0 && (
                            <div className="space-y-tight">
                                <Heading level={3} className="text-sm">
                                    {t('exceptions.decision')}
                                </Heading>
                                {row.decisions
                                    .slice()
                                    .reverse()
                                    .map((one) => (
                                        <ShadedRow key={one.ordinal} className="space-y-1 text-sm">
                                            <p className="text-content-emphasis">
                                                {t(`decision.${one.code}`)}
                                                {one.code !== 'ERROR' && `: ${t('decide.explained', { explained: cents(one.explained, currency), all: cents(one.about, currency) })}`}
                                            </p>
                                            {one === last && row.left && row.left !== '0' && <p className="text-content-emphasis">{t('decide.left', { amount: cents(row.left, currency) })}</p>}
                                            <p className="whitespace-pre-line text-content-default wrap-anywhere">{one.note}</p>
                                            <p className="text-xs text-content-muted">{tCount('conclusion.by', { name: one.by.name ?? tData('someone'), at: moment(one.at) })}</p>
                                        </ShadedRow>
                                    ))}
                            </div>
                        )}
                        {row.shortfall !== null && (row.canDecide || touched) && (
                            <div className="space-y-default">
                                <Heading level={3} className="text-sm">
                                    {t('item.decide')}
                                </Heading>
                                <DecisionForm row={row} at={at} onDecided={(next) => (setTouched(false), onDecided(next))} onTouched={setTouched} />
                            </div>
                        )}
                    </div>
                )}
            </Sheet.Body>
            <ConfirmDialog
                showModal={leaving}
                setShowModal={setLeaving}
                tone="danger"
                title={t('item.leaveTitle')}
                description={t('item.leaveText')}
                confirmLabel={t('item.leaveConfirm')}
                cancelLabel={tCount('enter.cancel')}
                onConfirm={() => {
                    setLeaving(false);
                    onClose();
                }}
            />
        </Sheet>
    );
}

const firstFound = (run: MarginRunView): MarginFound => MARGIN_FOUND.find((outcome) => foundOf(run, outcome).items > 0) ?? 'NEGATIVE';

/** The exceptions, the list of one of them, the sheet of one, and the conclusion. Nothing of it for a margin of the first rules. */
export function MarginExceptions({ at }: { at: MarginAt }) {
    const words = useMarginWords();
    const { t } = words;
    const { run } = at;
    const follow = useRunFollowUps(run.audit.id, run.id, run.can.record && !run.setAside);
    const [outcome, setOutcome] = useState<MarginFound>(() => firstFound(run));
    const [which, setWhich] = useState<Which>('ALL');
    const [open, setOpen] = useState<OpenException | null>(null);
    const results = useResults<MarginResultRow>(run.id, outcome, which);
    const { readAgain: readRows, replace } = results;
    const readAgain = useCallback(() => {
        at.readAgain();
        readRows();
    }, [at, readRows]);
    const here: MarginAt = { ...at, readAgain };
    const show = (next: MarginFound, only: Which) => {
        setOutcome(next);
        setWhich(only);
    };
    const showBelow = (next: MarginFound, only: Which = 'ALL') => {
        show(next, only);
        document.getElementById('margin-exceptions')?.scrollIntoView({ block: 'start' });
    };
    if (!run.parameters.thresholds) {
        return (
            <InlineNotice variant="info" id="margin-no-exceptions">
                {t('found.notWorkedOut')}
            </InlineNotice>
        );
    }
    return (
        <>
            <Found run={run} onShow={showBelow} />
            <ExceptionRows run={run} outcome={outcome} which={which} results={results} onShow={show} onOpen={(row) => setOpen({ outcome: row.outcome as MarginFound, rank: row.rank })} raise={follow.raise} />
            <RunFollowUpDialog at={follow} outcomeWord={(one) => t(`outcome.${one}`)} />
            <MarginConclusion at={here} onShow={(next) => showBelow(next, 'no')} />
            {open && (
                <ExceptionSheet
                    key={`${open.outcome} ${open.rank}`}
                    open={open}
                    listed={results.rows.find((row) => row.outcome === open.outcome && row.rank === open.rank)}
                    at={here}
                    onDecided={replace}
                    onClose={() => setOpen(null)}
                />
            )}
        </>
    );
}
