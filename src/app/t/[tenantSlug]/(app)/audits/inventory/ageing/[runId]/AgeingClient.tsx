'use client';

/**
 * ONE AGEING (Infleqt Audit 7d): what was found over every item, the items one by one with
 * both of their dates, and what the auditor concludes. Nothing here is "to be written
 * down": the thresholds are the auditor's, and so is the judgement.
 */
import { useCallback, useMemo, useState } from 'react';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { ShadedRow } from '@/components/ui/shaded-row';
import { MetaStrip } from '@/components/ui/meta-strip';
import { DataTable, createColumns } from '@/components/ui/table';
import { TableTitleButton } from '@/components/ui/table-title-cell';
import { TextLink } from '@/components/ui/text-link';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import type { AgeingResultRow, AgeingRunView } from '@/app-layer/usecases/audit-inventory-ageing';
import { AGEING_FOUND, AGEING_OUTCOMES, type AgeingFound, type AgeingOutcome } from '@/lib/audit-inventory/ageing';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';

import { datasetHref, wholeChoice } from '../../../datasets/_components/dataset-ui';
import { standingOfConclusion } from '../../counts/_components/count-ui';
import { keepInAddress } from '../../_components/inventory-ui';
import { WHICH, runPath, type Which } from '../../valuation/_components/valuation-ui';
import { useResults } from '../../valuation/[runId]/use-run';
import { ageingHref, thresholdsSaid, useAgeingCrumbs, useAgeingWords, type AgeingWords } from '../_components/ageing-ui';
import { ExportAgeing, SetAgeingAside } from './AgeingAside';
import { AgeingConclusion } from './AgeingConclusion';
import { AgeingItemSheet, type AgeingAt, type OpenAgeingItem } from './AgeingItem';

interface Address {
    initialShow?: string;
    initialItem?: string;
}

const canBeDecided = (outcome: AgeingOutcome): outcome is AgeingFound => AGEING_FOUND.some((one) => one === outcome);
const firstOutcome = (run: AgeingRunView): AgeingOutcome => AGEING_OUTCOMES.find((outcome) => run.figures.listed[outcome] > 0) ?? 'OBSOLETE';
const WRAPS = 'block min-w-0 md:max-w-44 md:whitespace-normal wrap-anywhere';

function HowMade({ tenantSlug, run }: { tenantSlug: string; run: AgeingRunView }) {
    const words = useAgeingWords();
    const { t, tData, day, moment } = words;
    const { parameters, figures, list, sources } = run;
    return (
        <div className="space-y-1 text-sm text-content-muted wrap-anywhere" id="ageing-how-made">
            <p>
                {t('result.list')}: {list.deleted ? t('result.deleted', { label: list.label }) : <TextLink href={datasetHref(tenantSlug, list.datasetId)}>{list.label}</TextLink>}, {day(list.day)}. {t('result.made', { name: run.madeBy.name ?? tData('someone'), at: moment(run.madeAt) })}
            </p>
            {parameters.source.from === 'LIST' ? (
                <p>{t('result.fromList')}</p>
            ) : (
                <>
                    <p>
                        {t('result.fromMovements')}:{' '}
                        {sources.map((one, i) => (
                            <span key={one.datasetId}>
                                {i > 0 && ', '}
                                {one.deleted ? t('result.deleted', { label: one.label }) : <TextLink href={datasetHref(tenantSlug, one.datasetId)}>{one.label}</TextLink>}
                            </span>
                        ))}
                        {figures.firstDay && `. ${t('result.covered', { from: day(figures.firstDay), to: day(list.day) })}`}
                    </p>
                    <p>{t(`form.basisOf.${parameters.source.basis}`)}.</p>
                    {parameters.source.leftOut.length > 0 && figures.leftOut && (
                        <p id="ageing-left-out">{t('result.leftOut', { types: parameters.source.leftOut.map(words.type).join(', '), lines: words.number(figures.leftOut.lines), quantity: words.decimal(figures.leftOut.quantity) })}</p>
                    )}
                    <p>{figures.yearDays === null ? t('result.noYears') : t('result.yearDays', { days: words.number(figures.yearDays) })}</p>
                </>
            )}
            <p>
                {thresholdsSaid(run, words)} {t('yours')}
            </p>
            {parameters.groups !== null && <p>{t('result.groups', { groups: parameters.groups.map(words.group).join(', ') })}</p>}
        </div>
    );
}

function Found({ run, onShow }: { run: AgeingRunView; onShow: (outcome: AgeingOutcome) => void }) {
    const { t, number, cents, items } = useAgeingWords();
    const { figures, list } = run;
    const notTested = figures.notTested.reduce((all, { items: its }) => all + its, 0);
    return (
        <section className="space-y-default" aria-labelledby="ageing-found-heading" id="ageing-found">
            <Heading level={2} id="ageing-found-heading">
                {t('result.found')}
            </Heading>
            <div className="grid grid-cols-1 gap-default md:grid-cols-3">
                {AGEING_FOUND.map((outcome) => (
                    <ShadedRow key={outcome} className="space-y-tight" id={`ageing-found-${outcome}`}>
                        <KPIStat label={t(`outcome.${outcome}`)} value={number(figures.found[outcome].items)} description={cents(figures.found[outcome].value, list.currency)} />
                        {figures.found[outcome].items > 0 && (
                            <Button variant="ghost" size="sm" onClick={() => onShow(outcome)}>
                                {t('conclusion.show')}
                            </Button>
                        )}
                    </ShadedRow>
                ))}
            </div>
            <ul className="space-y-1 text-sm text-content-default">
                <li>{t('result.all', { items: items(figures.all.items), value: cents(figures.all.value, list.currency) })}</li>
                <li>{t('result.moving', { items: items(figures.moving.items), value: cents(figures.moving.value, list.currency) })}</li>
                {figures.obsoleteUnknown.items > 0 && <li>{t('result.obsoleteUnknown', { items: items(figures.obsoleteUnknown.items) })}</li>}
                {figures.atLeast > 0 && <li>{t('result.atLeast', { items: items(figures.atLeast) })}</li>}
                {notTested > 0 && (
                    <li>
                        {t('result.notTested', { items: items(notTested) })}{' '}
                        <Button variant="ghost" size="sm" onClick={() => onShow('NOT_TESTED')}>
                            {t('conclusion.show')}
                        </Button>
                    </li>
                )}
                {figures.nothingInStock > 0 && <li>{t('result.nothingInStock', { items: items(figures.nothingInStock) })}</li>}
                {figures.unknown > 0 && <li>{t('result.unknown', { items: items(figures.unknown) })}</li>}
                {figures.movedAfter > 0 && <li>{t('result.movedAfter', { items: items(figures.movedAfter) })}</li>}
            </ul>
        </section>
    );
}

function DecisionSaid({ row, currency, words }: { row: AgeingResultRow; currency: string | null; words: AgeingWords }) {
    const { t, cents } = words;
    const last = row.decisions.at(-1);
    if (!last) return <span className="text-content-muted">{t('lines.undecided')}</span>;
    const decision = t(`decision.${last.code}`);
    return <span className="text-content-default">{last.code !== 'ERROR' && last.explained !== last.about ? t('lines.partExplained', { decision, explained: cents(last.explained, currency), all: cents(last.about, currency) }) : decision}</span>;
}

function Rows({ run, outcome, which, results, onShow, onOpen }: { run: AgeingRunView; outcome: AgeingOutcome; which: Which; results: ReturnType<typeof useResults<AgeingResultRow>>; onShow: (outcome: AgeingOutcome, which: Which) => void; onOpen: (row: AgeingResultRow) => void }) {
    const words = useAgeingWords();
    const { t, tInventory, tData, number, day, cents, pieces, decimal } = words;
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
        [words, t, outcome, currency, run.parameters.source.from, day, cents, pieces, decimal, onOpen],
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
                selectionEnabled={false}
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

function Results({ tenantSlug, run, onRun, readRun, initialShow, initialItem }: { tenantSlug: string; run: AgeingRunView; onRun: (next: AgeingRunView) => void; readRun: () => void } & Address) {
    const { t, name } = useAgeingWords();
    const [outcome, setOutcome] = useState<AgeingOutcome>(() => AGEING_OUTCOMES.find((one) => one === initialShow) ?? firstOutcome(run));
    const [open, setOpen] = useState<OpenAgeingItem | null>(() => (initialItem && /^[1-9]\d{0,5}$/.test(initialItem) ? { outcome, rank: Number(initialItem) } : null));
    const [which, setWhich] = useState<Which>('ALL');
    const results = useResults<AgeingResultRow>(run.id, outcome, which);
    const { readAgain: readRows, replace } = results;
    const readAgain = useCallback(() => {
        readRun();
        readRows();
    }, [readRun, readRows]);
    const at: AgeingAt = { run, onRun, readAgain };
    const show = (next: AgeingOutcome, only: Which) => {
        setOutcome(next);
        setWhich(only);
        keepInAddress({ show: next, item: null });
    };
    const showBelow = (next: AgeingOutcome, only: Which = 'ALL') => {
        show(next, only);
        document.getElementById('ageing-rows')?.scrollIntoView({ block: 'start' });
    };
    const openRow = useCallback((row: AgeingResultRow) => {
        setOutcome(row.outcome);
        setOpen({ outcome: row.outcome, rank: row.rank });
        keepInAddress({ show: row.outcome, item: String(row.rank) });
    }, []);
    return (
        <>
            {run.newer && (
                <InlineNotice variant="info" id="ageing-newer">
                    {t('result.newer')} <TextLink href={ageingHref(tenantSlug, run.newer.id)}>{name(run.newer)}</TextLink>
                </InlineNotice>
            )}
            <Found run={run} onShow={showBelow} />
            <Rows run={run} outcome={outcome} which={which} results={results} onShow={show} onOpen={openRow} />
            <AgeingConclusion at={at} onShow={(next) => showBelow(next, 'no')} />
            {open && (
                <AgeingItemSheet
                    key={`${open.outcome} ${open.rank}`}
                    open={open}
                    listed={results.rows.find((row) => row.outcome === open.outcome && row.rank === open.rank)}
                    at={at}
                    onDecided={replace}
                    onClose={() => {
                        setOpen(null);
                        keepInAddress({ item: null });
                    }}
                />
            )}
        </>
    );
}

export function AgeingClient({ tenantSlug, runId, ...address }: { tenantSlug: string; runId: string } & Address) {
    const words = useAgeingWords();
    const { t, tCount, tData, moment } = words;
    const { data: run, error, mutate } = useTenantSWR<AgeingRunView>(runPath(runId), { keepPreviousData: false });
    const crumbs = useAgeingCrumbs(tenantSlug, run?.audit);
    const [settingAside, setSettingAside] = useState(false);
    const concluded = run && standingOfConclusion(run.conclusion);
    const onRun = useCallback((next: AgeingRunView) => void mutate(next, { revalidate: false }), [mutate]);
    const readRun = useCallback(() => void mutate(), [mutate]);
    // A valuation's address opened here is not an ageing.
    const notAgeing = run !== undefined && run.procedure !== 'AGEING';
    return (
        <EntityDetailLayout
            id="ageing-detail"
            back={{ smart: true }}
            breadcrumbs={[...crumbs, { label: run && !notAgeing ? words.name(run) : t('title') }]}
            title={run && !notAgeing ? words.name(run) : t('title')}
            loading={!run && !error}
            error={(error && !run) || notAgeing ? { message: notAgeing ? t('refused.NOT_FOUND') : extractMutationError(error, tData('loadFailed')), onRetry: () => void mutate() } : null}
            meta={
                run &&
                !notAgeing && (
                    <MetaStrip
                        items={[
                            { kind: 'status', label: t('result.state'), value: t(run.setAside ? 'result.setAside' : 'result.inUse'), variant: run.setAside ? 'neutral' : 'success', id: 'ageing-state' },
                            ...(run.setAside ? [] : [{ kind: 'status' as const, label: tCount('conclusion.title'), value: tCount(`conclusion.state.${concluded!.key}`), variant: concluded!.variant, id: 'ageing-concluded' }]),
                        ]}
                    />
                )
            }
            actions={
                run &&
                !notAgeing && (
                    <>
                        {run.can.export && <ExportAgeing runId={run.id} />}
                        {run.can.record && (
                            <Button variant="secondary" size="sm" onClick={() => setSettingAside(true)} id="ageing-set-aside">
                                {t('aside.action')}
                            </Button>
                        )}
                    </>
                )
            }
        >
            {run && !notAgeing && (
                <div className="space-y-section">
                    <div className="space-y-default">
                        {run.setAside && (
                            <InlineNotice variant="info" id="ageing-aside" title={t('aside.isAside')}>
                                <p>{t('aside.by', { name: run.setAside.by.name ?? tData('someone'), at: moment(run.setAside.at), why: t(`aside.code.${run.setAside.code}`) })}</p>
                                {run.setAside.note && <p className="wrap-anywhere">{run.setAside.note}</p>}
                            </InlineNotice>
                        )}
                        {run.closed && (
                            <p className="text-sm text-content-muted" id="ageing-closed">
                                {t(run.audit.status === 'CANCELLED' ? 'closed.CANCELLED' : 'closed.COMPLETED')}
                            </p>
                        )}
                        {run.formulasChanged && (
                            <InlineNotice variant="warning" id="ageing-formulas-changed">
                                {t('result.formulasChanged')}
                            </InlineNotice>
                        )}
                        {run.warnings.map((warning) => (
                            <InlineNotice key={warning} variant="warning" id={`ageing-warning-${warning}`}>
                                {t(`warning.${warning}`)}
                            </InlineNotice>
                        ))}
                        <HowMade tenantSlug={tenantSlug} run={run} />
                    </div>
                    <Results tenantSlug={tenantSlug} run={run} onRun={onRun} readRun={readRun} {...address} />
                    {settingAside && (
                        <SetAgeingAside
                            run={run}
                            onClose={() => setSettingAside(false)}
                            onSetAside={(next) => {
                                setSettingAside(false);
                                onRun(next);
                            }}
                        />
                    )}
                </div>
            )}
        </EntityDetailLayout>
    );
}
