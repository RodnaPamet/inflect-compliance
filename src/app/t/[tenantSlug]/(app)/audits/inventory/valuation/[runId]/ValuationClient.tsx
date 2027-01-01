'use client';

/**
 * ONE VALUATION (Infleqt Audit 7c): what was found over every item, the items one by one
 * with how their figures were worked out, and what the auditor concludes. What was found
 * is never "to be written down": that is for the auditor to say.
 */
import { useCallback, useState } from 'react';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip } from '@/components/ui/meta-strip';
import { TextLink } from '@/components/ui/text-link';
import type { ResultRow, RunView, RunsView } from '@/app-layer/usecases/audit-inventory-runs';
import { VALUATION_OUTCOMES, type ValuationOutcome } from '@/lib/audit-inventory/valuation';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';

import { datasetHref } from '../../../datasets/_components/dataset-ui';
import { RequestsReopened } from '../../../datasets/_components/RequestReopenedNotice';
import { standingOfConclusion } from '../../counts/_components/count-ui';
import { keepInAddress } from '../../_components/inventory-ui';
import { runPath, useValuationCrumbs, useValuationWords, valuationHref, valuationsPath, type Which } from '../_components/valuation-ui';
import { RunFollowUpDialog, useRunFollowUps } from '../../_components/follow-ups';
import { ConclusionSection } from './ConclusionSection';
import { ExportValuation } from './ExportValuation';
import { Found } from './Found';
import { HowMade } from './HowMade';
import { ItemSheet, type OpenItem } from './ItemSheet';
import { OtherValuations } from './OtherValuations';
import { ResultRows, firstOutcome } from './ResultRows';
import { SetAsideModal } from './SetAsideModal';
import { useResults } from './use-run';

interface Address {
    initialShow?: string;
    initialItem?: string;
}

export function ValuationClient({ tenantSlug, runId, ...address }: { tenantSlug: string; runId: string } & Address) {
    const words = useValuationWords();
    const { t, tCount, tData, day, moment } = words;
    const { data: run, error, mutate } = useTenantSWR<RunView>(runPath(runId), { keepPreviousData: false });
    const crumbs = useValuationCrumbs(tenantSlug, run?.audit);
    const [settingAside, setSettingAside] = useState(false);
    const notes = run ? [run.list, ...run.sources].flatMap(({ label, kind, warnings }) => warnings.map((warning) => t('result.fileNote', { label, warning: words.fileWarning(warning, kind) }))) : [];
    const concluded = run && standingOfConclusion(run.conclusion);
    const onRun = useCallback((next: RunView) => void mutate(next, { revalidate: false }), [mutate]);
    const readRun = useCallback(() => void mutate(), [mutate]);
    return (
        <EntityDetailLayout
            id="valuation-detail"
            back={{ smart: true }}
            breadcrumbs={[...crumbs, { label: run ? words.name(run) : t('title') }]}
            title={run ? words.name(run) : t('title')}
            loading={!run && !error}
            error={error && !run ? { message: extractMutationError(error, tData('loadFailed')), onRetry: () => void mutate() } : null}
            meta={
                run && (
                    <MetaStrip
                        items={[
                            { kind: 'status', label: t('result.state'), value: t(run.setAside ? 'result.setAside' : 'result.inUse'), variant: run.setAside ? 'neutral' : 'success', id: 'valuation-state' },
                            ...(run.setAside ? [] : [{ kind: 'status' as const, label: tCount('conclusion.title'), value: tCount(`conclusion.state.${concluded!.key}`), variant: concluded!.variant, id: 'valuation-concluded' }]),
                        ]}
                    />
                )
            }
            actions={
                run && (
                    <>
                        {run.can.export && <ExportValuation runId={run.id} />}
                        {run.can.record && (
                            <Button variant="secondary" size="sm" onClick={() => setSettingAside(true)} id="valuation-set-aside">
                                {t('aside.action')}
                            </Button>
                        )}
                    </>
                )
            }
        >
            {run && (
                <div className="space-y-section">
                    <div className="space-y-default">
                        <p className="text-sm text-content-muted wrap-anywhere" id="valuation-list">
                            {t('result.list')}: {run.list.deleted ? t('result.deleted', { label: run.list.label }) : <TextLink href={datasetHref(tenantSlug, run.list.datasetId)}>{run.list.label}</TextLink>}, {day(run.list.day)}.{' '}
                            {t('result.made', { name: run.madeBy.name ?? tData('someone'), at: moment(run.madeAt) })}
                        </p>
                        {run.setAside && (
                            <InlineNotice variant="info" id="valuation-aside" title={t('aside.isAside')}>
                                <p>{t('aside.by', { name: run.setAside.by.name ?? tData('someone'), at: moment(run.setAside.at), why: t(`aside.code.${run.setAside.code}`) })}</p>
                                {run.setAside.note && <p className="wrap-anywhere">{run.setAside.note}</p>}
                            </InlineNotice>
                        )}
                        {run.closed && (
                            <p className="text-sm text-content-muted" id="valuation-closed">
                                {t(run.audit.status === 'CANCELLED' ? 'closed.CANCELLED' : 'closed.COMPLETED')}
                            </p>
                        )}
                        <RequestsReopened tenantSlug={tenantSlug} reopened={run.requestsReopened} mayImport={run.can.record} />
                        {run.formulasChanged && (
                            <InlineNotice variant="warning" id="valuation-formulas-changed">
                                {t('result.formulasChanged')}
                            </InlineNotice>
                        )}
                        {run.warnings.map((warning) => (
                            <InlineNotice key={warning} variant="warning" id={`valuation-warning-${warning}`}>
                                {t(`warning.${warning}`)}
                            </InlineNotice>
                        ))}
                        <p className="text-sm text-content-muted" id="valuation-materials">
                            {t('materials')}
                        </p>
                        <HowMade tenantSlug={tenantSlug} run={run} />
                        {notes.length > 0 && (
                            <div className="space-y-1 text-sm text-content-default wrap-anywhere" id="valuation-file-notes">
                                <p>{t('result.fileNotes')}:</p>
                                <ul className="list-disc space-y-1 pl-5">
                                    {notes.map((one) => (
                                        <li key={one}>{one}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                    <Results tenantSlug={tenantSlug} run={run} onRun={onRun} readRun={readRun} {...address} />
                    {settingAside && (
                        <SetAsideModal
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

function Results({ tenantSlug, run, onRun, readRun, initialShow, initialItem }: { tenantSlug: string; run: RunView; onRun: (next: RunView) => void; readRun: () => void } & Address) {
    const { t, name } = useValuationWords();
    const follow = useRunFollowUps(run.audit.id, run.id, run.can.record && !run.setAside);
    const [outcome, setOutcome] = useState<ValuationOutcome>(() => VALUATION_OUTCOMES.find((one) => one === initialShow) ?? firstOutcome(run));
    const [open, setOpen] = useState<OpenItem | null>(() => (initialItem && /^[1-9]\d{0,5}$/.test(initialItem) ? { outcome, rank: Number(initialItem) } : null));
    const [which, setWhich] = useState<Which>('ALL');
    const results = useResults(run.id, outcome, which);
    const { readAgain: readRows, replace } = results;
    // The figures of the others stand beside these.
    const others = useTenantSWR<RunsView>(valuationsPath(run.audit.id), { keepPreviousData: false }).data?.runs.filter(({ id }) => id !== run.id) ?? [];
    const readAgain = useCallback(() => {
        readRun();
        readRows();
    }, [readRun, readRows]);
    const at = { run, onRun, readAgain };

    const show = (next: ValuationOutcome, only: Which) => {
        setOutcome(next);
        setWhich(only);
        keepInAddress({ show: next, item: null });
    };
    const showBelow = (next: ValuationOutcome, only: Which) => {
        show(next, only);
        document.getElementById('valuation-rows')?.scrollIntoView({ block: 'start' });
    };
    const openItem = useCallback((item: OpenItem) => {
        setOutcome(item.outcome);
        setOpen(item);
        keepInAddress({ show: item.outcome, item: String(item.rank) });
    }, []);
    const openRow = useCallback((row: ResultRow) => openItem({ outcome: row.outcome, rank: row.rank }), [openItem]);
    return (
        <>
            {run.newer && (
                <InlineNotice variant="info" id="valuation-newer">
                    {t('result.newer')} <TextLink href={valuationHref(tenantSlug, run.newer.id)}>{name(run.newer)}</TextLink>
                </InlineNotice>
            )}
            <Found
                tenantSlug={tenantSlug}
                run={run}
                onShow={(next) => showBelow(next, 'ALL')}
                onOpen={openItem}
            />
            <ResultRows run={run} outcome={outcome} which={which} results={results} onShow={show} onOpen={openRow} raise={follow.raise} />
            <RunFollowUpDialog at={follow} outcomeWord={(outcome) => t(`outcome.${outcome}`)} />
            <ConclusionSection at={at} onShow={showBelow} />
            <OtherValuations tenantSlug={tenantSlug} runs={others} />
            {open && (
                <ItemSheet
                    key={`${open.outcome} ${open.rank}`}
                    tenantSlug={tenantSlug}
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
