'use client';

/**
 * One filing packet (Inflect Business P19).
 *
 *   Checks       what stops it and what an approver has to accept
 *   Content      the figures exactly as they were read
 *   Files        what a person uploads at the НАП portal
 *   Submissions  each time it was handed in, step by step
 *   History      who did what, and the other versions of the period
 *
 * The header offers the one next step first. Every step names the version on
 * screen; a packet changed meanwhile is read again and the person acts again.
 */
import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Ban, CheckCircle2, FilePen, Play, Send, Undo2, Upload } from 'lucide-react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { PACKET_STATE_VARIANT, packetHref, packetState, type FilingPacketDetailWire, type NapAuthorityWire } from '@/lib/erp/filing/filing-ui';
import { openAttemptOf, PACKET_TABS, packetSteps, packetTabOf, packetWait, type PacketStep, type PacketTab } from '@/lib/erp/filing/packet-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useClosePeople } from '../../../close/use-people';
import { useFilingRefusal } from '../../use-filing-send';
import { useFilingPeriod } from '../../use-filing-words';
import { BuildProgress } from '../BuildProgress';
import { usePacketBuild } from '../use-packet-build';
import { AttemptPrepareModal } from './AttemptPrepareModal';
import { PacketApproveModal } from './PacketApproveModal';
import { PacketContent } from './PacketContent';
import { PacketCorrectModal } from './PacketCorrectModal';
import { PacketFiles } from './PacketFiles';
import { PacketFindings } from './PacketFindings';
import { PacketHistory } from './PacketHistory';
import { PacketStepModal } from './PacketStepModal';
import { PacketSubmissions } from './PacketSubmissions';

const STEP_ICON: Readonly<Record<PacketStep, React.ReactElement>> = {
    continueBuild: <Play />, submit: <Send />, approve: <CheckCircle2 />, prepareAttempt: <Upload />, correct: <FilePen />, returnToPreparer: <Undo2 />, withdraw: <Ban />,
};
const WAIT_VARIANT = { BLOCKERS: 'error', STOPPED: 'warning', OUTDATED: 'warning', WRITTEN_NOTICE: 'warning', CLOSED: 'info', ACCEPTED: 'success', REJECTED: 'error' } as const;

export function PacketClient({
    detail,
    company,
    currency,
    authorities,
    userId,
}: {
    detail: FilingPacketDetailWire;
    company: string;
    currency: string;
    /** The powers of attorney that may file this for the company today. */
    authorities: readonly NapAuthorityWire[];
    userId: string;
}) {
    const t = useTranslations('modules');
    const router = useRouter();
    const toast = useToast();
    const { tenantSlug } = useTenantContext();
    const nameOf = useClosePeople(userId);
    const period = useFilingPeriod();
    const refusal = useFilingRefusal();
    const [tab, setTab] = useState<PacketTab>(() => packetTabOf(detail));
    const [step, setStep] = useState<PacketStep | null>(null);
    const build = usePacketBuild(useCallback(() => router.refresh(), [router]));

    const { packet } = detail;
    const service = t(`erp.filings.service.${packet.filingService}`);
    const title = t('erp.filings.packet.title', { service, period: period(packet.periodLabel, true) });
    const state = packetState(packet);
    const wait = packetWait(detail);
    const due = packet.settledOutcome ? null : (detail.filing?.deadline ?? detail.deadline?.dueDay ?? null);
    // A submission already handed off no longer waits for the hand-off.
    const open = openAttemptOf(detail);
    const waitsForHandoff = packet.packetStatus === 'APPROVED' && !packet.settledOutcome && wait !== 'WRITTEN_NOTICE' && (!open || open.attemptStatus === 'READY');

    const close = (ok: boolean, message: string) => {
        setStep(null);
        if (ok) toast.success(message);
        else toast.error(message);
        router.refresh();
    };
    const stale = () => close(false, t('erp.filings.refusal.ERP_STALE_VERSION'));
    const done = (message: string) => close(true, message);
    const act = (next: PacketStep) => (next === 'continueBuild' ? void build.resume(packet) : setStep(next));

    const meta: MetaItem[] = [
        { kind: 'status', label: t('erp.filings.packet.state'), value: t(`erp.filings.packetState.${state}`), variant: PACKET_STATE_VARIANT[state], id: 'erp-packet-state' },
        { label: t('erp.filings.packet.versionLabel'), value: String(packet.revision) },
        { label: t('erp.filings.filters.book'), value: company },
        ...(due ? [{ label: t('erp.filings.calendar.colDue'), value: formatDate(due), id: 'erp-packet-due' }] : []),
        { label: t('erp.filings.packet.preparedBy'), value: `${nameOf(packet.preparedByUserId)}, ${formatDateTime(packet.createdAt)}` },
        ...(packet.approvedAt ? [{ label: t('erp.filings.packet.approvedBy'), value: `${nameOf(packet.approvedByUserId)}, ${formatDateTime(packet.approvedAt)}` }] : []),
    ];
    const steps = packetSteps(detail);
    const counts: Partial<Record<PacketTab, number>> = { checks: packet.blockerCount + packet.warningCount, files: packet.files.length, submissions: detail.attempts.length };

    return (
        <EntityDetailLayout<PacketTab>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.filings.title'), href: `/t/${tenantSlug}/erp/filings?book=${encodeURIComponent(packet.bookId)}` }, { label: title }]}
            title={title}
            meta={<MetaStrip items={meta} />}
            actions={
                steps.length > 0 ? (
                    <div className="flex flex-wrap gap-compact">
                        {steps.map(({ step: s, next }) => (
                            <Button key={s} variant={next ? 'primary' : 'secondary'} icon={STEP_ICON[s]} onClick={() => act(s)} disabled={build.building} id={`erp-packet-${s}`}>
                                {t(`erp.filings.packet.step.${s}`)}
                            </Button>
                        ))}
                    </div>
                ) : undefined
            }
            tabs={PACKET_TABS.map((key) => ({ key, label: t(`erp.filings.packet.tab.${key}`), count: counts[key] || undefined }))}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                {build.building && <BuildProgress steps={build.steps} />}
                {build.error && <InlineNotice variant="error">{build.error}</InlineNotice>}
                {!build.building && (
                    <InlineNotice variant={wait in WAIT_VARIANT ? WAIT_VARIANT[wait as keyof typeof WAIT_VARIANT] : 'info'} id="erp-packet-wait">
                        {wait === 'STOPPED' ? refusal(detail.stopped) : wait === 'CLOSED' ? t(`erp.filings.closedCode.${packet.closedCode ?? 'SOURCE_CHANGED'}`) : t(`erp.filings.wait.${wait}`)}
                    </InlineNotice>
                )}
                {waitsForHandoff && detail.handoffStopped && (
                    <InlineNotice variant="warning" id="erp-packet-no-handoff" title={t('erp.filings.packet.noHandoff')}>
                        {refusal(detail.handoffStopped)}
                    </InlineNotice>
                )}
                {detail.changedSinceFiled && (
                    <InlineNotice variant="warning" id="erp-packet-changed" title={t('erp.filings.standing.CHANGED')}>
                        {t('erp.filings.packet.changedSinceFiled')}
                    </InlineNotice>
                )}
                {packet.approvedAlone && <InlineNotice variant="info">{t('erp.filings.packet.approvedAloneNote')}</InlineNotice>}

                {tab === 'checks' && <PacketFindings packet={packet} currency={currency} />}
                {tab === 'content' && <PacketContent packet={packet} currency={currency} />}
                {tab === 'files' && <PacketFiles packet={packet} mayDownload={detail.can.downloadFiles} />}
                {tab === 'submissions' && <PacketSubmissions detail={detail} nameOf={nameOf} onDone={done} onStale={stale} />}
                {tab === 'history' && <PacketHistory detail={detail} nameOf={nameOf} />}
            </div>

            {(step === 'submit' || step === 'returnToPreparer' || step === 'withdraw') && (
                <PacketStepModal packet={packet} step={step} onClose={() => setStep(null)} onStale={stale} onDone={() => done(t(`erp.filings.packet.done.${step}`))} />
            )}
            {step === 'approve' && (
                <PacketApproveModal packet={packet} own={detail.own} onClose={() => setStep(null)} onStale={stale} onDone={() => done(t('erp.filings.packet.done.approve'))} />
            )}
            {step === 'correct' && (
                <PacketCorrectModal packet={packet} onClose={() => setStep(null)} onDone={(id) => router.push(packetHref(tenantSlug, id))} />
            )}
            {step === 'prepareAttempt' && (
                <AttemptPrepareModal
                    detail={detail}
                    authorities={authorities}
                    userId={userId}
                    onClose={() => setStep(null)}
                    onStale={stale}
                    onDone={() => {
                        setTab('submissions');
                        done(t('erp.filings.attempt.done.prepare'));
                    }}
                />
            )}
        </EntityDetailLayout>
    );
}
