'use client';

/**
 * ONE COUNT BROUGHT TO ANOTHER DAY (Infleqt Audit 7e): how it was made, what it found, line
 * by line with how each was brought to the list's day, what it says of the whole when the
 * list is the count's own, and what the auditor concludes. The program concludes nothing.
 */
import { useCallback, useState } from 'react';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { MetaStrip } from '@/components/ui/meta-strip';
import { ShadedRow } from '@/components/ui/shaded-row';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { ComparisonResultRow, ComparisonRunView } from '@/app-layer/usecases/audit-inventory-comparison';
import { COMPARISON_OUTCOMES, type ComparisonOutcome } from '@/lib/audit-inventory/count-comparison';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';

import { datasetHref } from '../../../datasets/_components/dataset-ui';
import { RequestsReopened } from '../../../datasets/_components/RequestReopenedNotice';
import { countHref, standingOfConclusion } from '../../counts/_components/count-ui';
import { keepInAddress } from '../../_components/inventory-ui';
import { runPath, type Which } from '../../valuation/_components/valuation-ui';
import { useResults } from '../../valuation/[runId]/use-run';
import { newComparisonHref, useComparisonCrumbs, useComparisonWords } from '../_components/comparison-ui';
import { RunFollowUpDialog, useRunFollowUps } from '../../_components/follow-ups';
import { ExportComparison, SetComparisonAside } from './ComparisonAside';
import { ComparisonConclusion } from './ComparisonConclusion';
import { ComparisonLineSheet, type ComparisonAt, type OpenComparisonLine } from './ComparisonLine';
import { Rows } from './ComparisonRows';
import { ComparisonSays } from './ComparisonSays';

interface Address {
    initialShow?: string;
    initialItem?: string;
}

const firstOutcome = (run: ComparisonRunView): ComparisonOutcome => COMPARISON_OUTCOMES.find((outcome) => run.figures.outcomes[outcome].lines > 0) ?? 'SHORTAGE';

function HowMade({ tenantSlug, run }: { tenantSlug: string; run: ComparisonRunView }) {
    const words = useComparisonWords();
    const { t, tData, day, moment, number, decimal } = words;
    const { parameters, figures, list, sources } = run;
    return (
        <div className="space-y-1 text-sm text-content-muted wrap-anywhere" id="comparison-how-made">
            <p>
                {t('result.count')}: <TextLink href={countHref(tenantSlug, run.count.id, 'results')}>{words.countName(run.count)}</TextLink>. {t('result.list')}: {list.deleted ? t('result.deleted', { label: list.label }) : <TextLink href={datasetHref(tenantSlug, list.datasetId)}>{list.label}</TextLink>}, {day(list.day)}.{' '}
                {t('result.made', { name: run.madeBy.name ?? tData('someone'), at: moment(run.madeAt) })}
            </p>
            {!parameters.listIsCountsOwn && <p id="comparison-another-list">{t('result.anotherList')}</p>}
            {sources.length > 0 ? (
                <p>
                    {t('result.movements')}:{' '}
                    {sources.map((one, i) => (
                        <span key={one.datasetId}>
                            {i > 0 && ', '}
                            {one.deleted ? t('result.deleted', { label: one.label }) : <TextLink href={datasetHref(tenantSlug, one.datasetId)}>{one.label}</TextLink>}
                        </span>
                    ))}
                    {figures.days && `. ${t('result.covered', { from: day(figures.days.from), to: day(figures.days.to) })}`}
                </p>
            ) : (
                <p>{t('result.movementsNotNeeded')}</p>
            )}
            {parameters.leftOut.length > 0 && <p id="comparison-left-out">{t('result.leftOut', { types: parameters.leftOut.map(words.type).join(', '), lines: number(figures.leftOut.lines), quantity: decimal(figures.leftOut.quantity) })}</p>}
            {figures.comparedBy.length > 0 && <p>{figures.comparedBy.map(({ by, lines }) => t('result.comparedBy', { how: t(`by.${by}`), lines: number(lines) })).join(' ')}</p>}
        </div>
    );
}

function Found({ run, onShow }: { run: ComparisonRunView; onShow: (outcome: ComparisonOutcome) => void }) {
    const { t, number, cents } = useComparisonWords();
    const { figures, list } = run;
    return (
        <section className="space-y-default" aria-labelledby="comparison-found-heading" id="comparison-found">
            <Heading level={2} id="comparison-found-heading">
                {t('result.found')}
            </Heading>
            <div className="grid grid-cols-1 gap-default md:grid-cols-4">
                {COMPARISON_OUTCOMES.map((outcome) => {
                    const { lines, value, withoutValue } = figures.outcomes[outcome];
                    return (
                        <ShadedRow key={outcome} className="space-y-tight" id={`comparison-found-${outcome}`}>
                            <KPIStat label={t(`outcome.${outcome}`)} value={number(lines)} description={outcome === 'SHORTAGE' || outcome === 'SURPLUS' ? [cents(value, list.currency), withoutValue > 0 ? t('result.withoutValue', { count: number(withoutValue) }) : null].filter(Boolean).join(', ') : undefined} />
                            {lines > 0 && (
                                <Button variant="ghost" size="sm" onClick={() => onShow(outcome)}>
                                    {t('conclusion.show')}
                                </Button>
                            )}
                        </ShadedRow>
                    );
                })}
            </div>
            {figures.notCompared.length > 0 && (
                <ul className="space-y-1 text-sm text-content-default" id="comparison-why-not">
                    {figures.notCompared.map(({ why, lines }) => (
                        <li key={why}>{t('result.whyNot', { why: t(`why.${why}`), lines: number(lines) })}</li>
                    ))}
                </ul>
            )}
        </section>
    );
}

function Results({ run, onRun, readRun, initialShow, initialItem }: { run: ComparisonRunView; onRun: (next: ComparisonRunView) => void; readRun: () => void } & Address) {
    const { t } = useComparisonWords();
    const [outcome, setOutcome] = useState<ComparisonOutcome>(() => COMPARISON_OUTCOMES.find((one) => one === initialShow) ?? firstOutcome(run));
    const follow = useRunFollowUps(run.audit.id, run.id, run.can.record && !run.setAside);
    const [open, setOpen] = useState<OpenComparisonLine | null>(() => (initialItem && /^[1-9]\d{0,5}$/.test(initialItem) ? { outcome, rank: Number(initialItem) } : null));
    const [which, setWhich] = useState<Which>('ALL');
    const results = useResults<ComparisonResultRow>(run.id, outcome, which);
    const { readAgain: readRows, replace } = results;
    const readAgain = useCallback(() => {
        readRun();
        readRows();
    }, [readRun, readRows]);
    const at: ComparisonAt = { run, onRun, readAgain };
    const show = (next: ComparisonOutcome, only: Which) => {
        setOutcome(next);
        setWhich(only);
        keepInAddress({ show: next, item: null });
    };
    const showBelow = (next: ComparisonOutcome, only: Which = 'ALL') => {
        show(next, only);
        document.getElementById('comparison-rows')?.scrollIntoView({ block: 'start' });
    };
    const openAt = useCallback((line: { outcome: ComparisonOutcome; rank: number }) => {
        setOutcome(line.outcome);
        setOpen({ outcome: line.outcome, rank: line.rank });
        keepInAddress({ show: line.outcome, item: String(line.rank) });
    }, []);
    return (
        <>
            <Found run={run} onShow={showBelow} />
            <ComparisonSays run={run} onOpen={openAt} onShow={showBelow} />
            <Rows run={run} outcome={outcome} which={which} results={results} onShow={show} onOpen={openAt} raise={follow.raise} />
            <RunFollowUpDialog at={follow} outcomeWord={(outcome) => t(`outcome.${outcome}`)} />
            <ComparisonConclusion at={at} onShow={(next) => showBelow(next, next === 'NOT_COMPARED' ? 'ALL' : 'no')} />
            {open && (
                <ComparisonLineSheet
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

export function ComparisonClient({ tenantSlug, runId, ...address }: { tenantSlug: string; runId: string } & Address) {
    const words = useComparisonWords();
    const { t, tCount, tData, moment } = words;
    const { data: run, error, mutate } = useTenantSWR<ComparisonRunView>(runPath(runId), { keepPreviousData: false });
    const crumbs = useComparisonCrumbs(tenantSlug, run?.audit);
    const [settingAside, setSettingAside] = useState(false);
    const concluded = run && standingOfConclusion(run.conclusion);
    const onRun = useCallback((next: ComparisonRunView) => void mutate(next, { revalidate: false }), [mutate]);
    const readRun = useCallback(() => void mutate(), [mutate]);
    // A valuation's or an ageing's address opened here is not a comparison.
    const notComparison = run !== undefined && run.procedure !== 'COUNT_COMPARISON';
    const shown = run && !notComparison ? run : undefined;
    return (
        <EntityDetailLayout
            id="comparison-detail"
            back={{ smart: true }}
            breadcrumbs={[...crumbs, { label: shown ? words.name(shown) : t('title') }]}
            title={shown ? words.name(shown) : t('title')}
            loading={!run && !error}
            error={(error && !run) || notComparison ? { message: notComparison ? t('refused.NOT_FOUND') : extractMutationError(error, tData('loadFailed')), onRetry: () => void mutate() } : null}
            meta={
                shown && (
                    <MetaStrip
                        items={[
                            { kind: 'status', label: t('result.state'), value: t(shown.setAside ? 'result.setAside' : 'result.inUse'), variant: shown.setAside ? 'neutral' : 'success', id: 'comparison-state' },
                            ...(shown.setAside ? [] : [{ kind: 'status' as const, label: tCount('conclusion.title'), value: tCount(`conclusion.state.${concluded!.key}`), variant: concluded!.variant, id: 'comparison-concluded' }]),
                        ]}
                    />
                )
            }
            actions={
                shown && (
                    <>
                        {shown.can.export && <ExportComparison runId={shown.id} />}
                        {shown.can.record && (
                            <Button variant="secondary" size="sm" onClick={() => setSettingAside(true)} id="comparison-set-aside">
                                {t('aside.action')}
                            </Button>
                        )}
                    </>
                )
            }
        >
            {shown && (
                <div className="space-y-section">
                    <div className="space-y-default">
                        {shown.setAside && (
                            <InlineNotice variant="info" id="comparison-aside" title={t('aside.isAside')}>
                                <p>{t('aside.by', { name: shown.setAside.by.name ?? tData('someone'), at: moment(shown.setAside.at), why: t(`aside.code.${shown.setAside.code}`) })}</p>
                                {shown.setAside.note && <p className="wrap-anywhere">{shown.setAside.note}</p>}
                            </InlineNotice>
                        )}
                        {shown.closed && (
                            <p className="text-sm text-content-muted" id="comparison-closed">
                                {t(shown.audit.status === 'CANCELLED' ? 'closed.CANCELLED' : 'closed.COMPLETED')}
                            </p>
                        )}
                        <RequestsReopened tenantSlug={tenantSlug} reopened={shown.requestsReopened} mayImport={shown.can.record} />
                        {shown.madeBeforeLastChange && !shown.setAside && (
                            <InlineNotice variant="warning" id="comparison-count-changed">
                                {t('result.countChanged')}{' '}
                                {shown.can.record && <TextLink href={newComparisonHref(tenantSlug, shown.audit.id, shown.count.id)}>{t('result.compareAgain')}</TextLink>}
                            </InlineNotice>
                        )}
                        {shown.formulasChanged && (
                            <InlineNotice variant="warning" id="comparison-formulas-changed">
                                {t('result.formulasChanged')}
                            </InlineNotice>
                        )}
                        {shown.warnings.map((warning) => (
                            <InlineNotice key={warning} variant="warning" id={`comparison-warning-${warning}`}>
                                {t(`warning.${warning}`, { lines: words.number(shown.figures.firstDayReceipts), day: shown.figures.lastDay ? words.day(shown.figures.lastDay) : '' })}
                            </InlineNotice>
                        ))}
                        <HowMade tenantSlug={tenantSlug} run={shown} />
                    </div>
                    <Results run={shown} onRun={onRun} readRun={readRun} {...address} />
                    {settingAside && (
                        <SetComparisonAside
                            run={shown}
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

