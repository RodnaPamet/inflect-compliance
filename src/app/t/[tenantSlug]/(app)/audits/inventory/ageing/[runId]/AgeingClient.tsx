'use client';

/**
 * ONE AGEING (Infleqt Audit 7d): what was found over every item, the items one by one with
 * both of their dates, and what the auditor concludes. Nothing here is "to be written
 * down": the thresholds are the auditor's, and so is the judgement.
 */
import { useCallback, useState } from 'react';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { ShadedRow } from '@/components/ui/shaded-row';
import { MetaStrip } from '@/components/ui/meta-strip';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { AgeingResultRow, AgeingRunView } from '@/app-layer/usecases/audit-inventory-ageing';
import { AGEING_FOUND, AGEING_OUTCOMES, type AgeingOutcome } from '@/lib/audit-inventory/ageing';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';

import { datasetHref } from '../../../datasets/_components/dataset-ui';
import { RequestsReopened } from '../../../datasets/_components/RequestReopenedNotice';
import { standingOfConclusion } from '../../counts/_components/count-ui';
import { keepInAddress } from '../../_components/inventory-ui';
import { runPath, type Which } from '../../valuation/_components/valuation-ui';
import { useResults } from '../../valuation/[runId]/use-run';
import { ageingHref, thresholdsSaid, useAgeingCrumbs, useAgeingWords } from '../_components/ageing-ui';
import { RunFollowUpDialog, useRunFollowUps } from '../../_components/follow-ups';
import { ExportAgeing, SetAgeingAside } from './AgeingAside';
import { AgeingConclusion } from './AgeingConclusion';
import { Rows } from './AgeingRows';
import { AgeingItemSheet, type AgeingAt, type OpenAgeingItem } from './AgeingItem';

interface Address {
    initialShow?: string;
    initialItem?: string;
}

const firstOutcome = (run: AgeingRunView): AgeingOutcome => AGEING_OUTCOMES.find((outcome) => run.figures.listed[outcome] > 0) ?? 'OBSOLETE';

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
                    <p>{figures.yearDays === null ? t('result.yearsNotWorkedOut') : t('result.yearDays', { days: words.number(figures.yearDays) })}</p>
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


function Results({ tenantSlug, run, onRun, readRun, initialShow, initialItem }: { tenantSlug: string; run: AgeingRunView; onRun: (next: AgeingRunView) => void; readRun: () => void } & Address) {
    const { t, name } = useAgeingWords();
    const follow = useRunFollowUps(run.audit.id, run.id, run.can.record && !run.setAside);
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
            <Rows run={run} outcome={outcome} which={which} results={results} onShow={show} onOpen={openRow} raise={follow.raise} />
            <RunFollowUpDialog at={follow} outcomeWord={(outcome) => t(`outcome.${outcome}`)} />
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
                        <RequestsReopened tenantSlug={tenantSlug} reopened={run.requestsReopened} mayImport={run.can.record} />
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
