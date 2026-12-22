'use client';

/**
 * One pay run (Inflect Business P23): what it comes to and what is owed to
 * whom, everybody on it and everybody left out of it with the reason, what
 * changed since last month, the checks, and the payment list once approved.
 *
 * Every act is offered as the server's `can` says and names the version on
 * screen. Nothing here pays anybody or files anything, and the page says so.
 */
import { useCallback, useState } from 'react';
import { EntityDetailLayout, type EntityDetailTab } from '@/components/layout/EntityDetailLayout';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip } from '@/components/ui/meta-strip';
import { ApiClientError } from '@/lib/api-client';
import type { PayRunView } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate, formatMonthYear } from '@inflect/ui/lib/format-date';
import { useHrT } from '../../use-hr-ui';
import { PAY_RUN_STATUS_VARIANT, PAYROLL_PATH, payRunPath } from '../payroll-ui';
import { PreparePayRunModal } from '../PreparePayRunModal';
import { ApproveModal } from './ApproveModal';
import { ChangesPanel } from './ChangesPanel';
import { ChecksPanel } from './ChecksPanel';
import { OverviewPanel } from './OverviewPanel';
import { PaymentPanel } from './PaymentPanel';
import { DiscardModal, PostModal, SubmitModal } from './RunStepModals';
import { PayslipSheet } from './PayslipSheet';
import { PeoplePanel } from './PeoplePanel';
import { PAY_RUN_TABS, type PayRunTab } from './tabs';

type Act = 'submit' | 'approve' | 'post' | 'correct' | 'discard';
export interface PayRunViewer {
    /** Holds the right to approve payroll, whoever prepared this run. */
    readonly approves: boolean;
    readonly bank: boolean;
}

export function PayRunClient({ runId, viewer, initialTab, today }: { runId: string; viewer: PayRunViewer; initialTab: PayRunTab; today: string }) {
    const t = useHrT();
    const tenantHref = useTenantHref();
    const push = useGuardedPush();
    const { data: run, error, isLoading, mutate } = useTenantSWR<PayRunView>(payRunPath(runId));
    const [chosenTab, setChosenTab] = useState<PayRunTab>(initialTab);
    const [act, setAct] = useState<Act | null>(null);
    const [personId, setPersonId] = useState<string | null>(null);
    const [waiting, setWaiting] = useState(false);

    const setTab = useCallback((next: PayRunTab) => {
        setChosenTab(next);
        const url = new URL(window.location.href);
        if (next === 'overview') url.searchParams.delete('tab');
        else url.searchParams.set('tab', next);
        window.history.replaceState(window.history.state, '', url.toString());
    }, []);

    const reread = () => void mutate();
    const close = () => setAct(null);
    const done = () => {
        close();
        reread();
    };
    const hasPayment = viewer.bank && run?.status === 'APPROVED';
    const tab: PayRunTab = chosenTab === 'payment' && !hasPayment ? 'overview' : chosenTab;
    const tabs: EntityDetailTab<PayRunTab>[] = PAY_RUN_TABS.filter((key) => key !== 'payment' || hasPayment).map((key) => ({ key, label: t(`erp.payroll.tab.${key}`) }));
    const missing = error instanceof ApiClientError && error.status === 404;
    const title = run ? t('erp.payroll.run.title', { kind: t(`erp.payroll.kind.${run.runKind}`), month: formatMonthYear(`${run.periodCode}-01`) }) : t('erp.payroll.title');
    const step = { run, onDone: done, onReread: reread, onClose: close };

    return (
        <EntityDetailLayout<PayRunTab>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.payroll.title'), href: tenantHref(PAYROLL_PATH) }, { label: title }]}
            title={title}
            meta={
                run && (
                    <MetaStrip
                        items={[
                            { kind: 'status', label: t('erp.payroll.col.status'), value: t(`erp.payroll.status.${run.status}`), variant: PAY_RUN_STATUS_VARIANT[run.status] },
                            { label: t('erp.payroll.run.number'), value: String(run.runNumber) },
                            { label: t('erp.payroll.col.paymentOn'), value: formatDate(run.paymentOn) },
                            { label: t('erp.payroll.run.booked'), value: t(run.posted ? 'erp.payroll.run.posted' : 'erp.payroll.run.notPosted') },
                        ]}
                    />
                )
            }
            actions={run && <Actions run={run} onAct={setAct} />}
            loading={isLoading && !run}
            error={error && !run && !missing ? { message: t('erp.hr.common.loadFailed'), onRetry: reread } : null}
            empty={missing && !run ? { message: t('erp.payroll.notFound') } : null}
            tabs={tabs}
            activeTab={tab}
            onTabChange={setTab}
        >
            {run && (
                <div className="space-y-default">
                    <InlineNotice variant="info" id="erp-payroll-nothing-leaves" title={t('erp.payroll.run.nothingLeavesTitle')}>
                        {t('erp.payroll.run.nothingLeaves')}
                    </InlineNotice>
                    <StandingNotices run={run} approves={viewer.approves} />
                    {waiting && !run.posted && (
                        <InlineNotice variant="info" id="erp-payroll-post-waiting">
                            {t('erp.payroll.post.waiting')}
                        </InlineNotice>
                    )}
                    {tab === 'overview' && <OverviewPanel run={run} onOpenPerson={setPersonId} />}
                    {tab === 'people' && <PeoplePanel run={run} onOpen={setPersonId} />}
                    {tab === 'changes' && <ChangesPanel run={run} />}
                    {tab === 'checks' && <ChecksPanel run={run} />}
                    {tab === 'payment' && <PaymentPanel run={run} mayComplete={viewer.approves} />}
                </div>
            )}
            {run && personId && <PayslipSheet runId={run.id} employmentId={personId} onClose={() => setPersonId(null)} />}
            {run && act === 'submit' && <SubmitModal {...step} run={run} />}
            {run && act === 'discard' && <DiscardModal {...step} run={run} />}
            {run && act === 'approve' && <ApproveModal {...step} run={run} />}
            {run && act === 'post' && (
                <PostModal
                    {...step}
                    run={run}
                    onDone={(body) => {
                        setWaiting((body as { posted?: boolean } | null)?.posted === false);
                        done();
                    }}
                />
            )}
            {run && act === 'correct' && (
                <PreparePayRunModal bookId={run.bookId} today={today} corrects={run.periodCode} onClose={close} onReread={reread} onPrepared={(id) => push(tenantHref(`${PAYROLL_PATH}/${id}`))} />
            )}
        </EntityDetailLayout>
    );
}

function Actions({ run, onAct }: { run: PayRunView; onAct: (act: Act) => void }) {
    const t = useHrT();
    // One step is next at any time: hand over, then approve, then book.
    const next = (['submit', 'approve', 'post'] as const).find((step) => run.can[step]);
    return (
        <>
            {run.can.correct && (
                <OverflowAction label={t('erp.payroll.correct.open')} onSelect={() => onAct('correct')}>
                    <Button variant="secondary" size="sm" onClick={() => onAct('correct')} id="erp-payroll-open-correct">
                        {t('erp.payroll.correct.open')}
                    </Button>
                </OverflowAction>
            )}
            {run.can.discard && (
                <Button variant="destructive" size="sm" onClick={() => onAct('discard')} id="erp-payroll-open-discard">
                    {t('erp.payroll.discard.open')}
                </Button>
            )}
            {next && (
                <PrimaryAction>
                    <Button variant="primary" size="sm" onClick={() => onAct(next)} id={`erp-payroll-open-${next}`}>
                        {t(`erp.payroll.${next}.open`)}
                    </Button>
                </PrimaryAction>
            )}
        </>
    );
}

/** What stands in the way of this run, and why the reader is not offered its approval. */
function StandingNotices({ run, approves }: { run: PayRunView; approves: boolean }) {
    const t = useHrT();
    const undecided = run.status === 'PREPARED' || run.status === 'SUBMITTED';
    const nobody = run.peopleCount === run.isolatedCount;
    const blockers = undecided ? [!run.timeCurrent && 'timeMoved', !run.reconciled && 'notReconciled', nobody && 'nobodyCalculated'].filter((x): x is string => Boolean(x)) : [];
    const unknown = t('erp.payroll.common.unknownPerson');
    const names = [...new Set([run.preparedByName ?? unknown, run.submittedByName ?? unknown])].join(', ');
    return (
        <>
            {blockers.map((key) => (
                <InlineNotice key={key} variant="warning" id={`erp-payroll-blocked-${key}`} title={t(`erp.payroll.blocked.${key}.title`)}>
                    {t(`erp.payroll.blocked.${key}.body`)}
                </InlineNotice>
            ))}
            {run.status === 'SUBMITTED' && !run.can.approve && blockers.length === 0 && (
                <InlineNotice variant="info" id="erp-payroll-approver-other" title={t('erp.payroll.approve.waitingTitle')}>
                    {t(approves ? 'erp.payroll.approve.notYours' : 'erp.payroll.approve.waiting', { names })}
                </InlineNotice>
            )}
            {run.status === 'DISCARDED' && (
                <InlineNotice variant="info" id="erp-payroll-discarded" title={t('erp.payroll.discard.discardedTitle')}>
                    {run.discardCode ? t(`erp.payroll.discard.code.${run.discardCode}`) : null}
                    {run.specialistNote ? ` ${run.specialistNote}` : null}
                </InlineNotice>
            )}
        </>
    );
}
