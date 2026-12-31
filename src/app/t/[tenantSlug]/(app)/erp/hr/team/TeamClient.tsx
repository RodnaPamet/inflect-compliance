'use client';

/**
 * Leave, for a manager and for oneself (Inflect Business P22.3). Requests a
 * manager may decide name paid or unpaid leave, as the person asked for it.
 * The team's days away name nobody's reason, and the page offers no way to
 * ask for one.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { AbsenceView, MyLeave, TeamAvailability } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { BalanceFigures } from '../_time/BalanceFigures';
import { daysText, MonthNavigator } from '../_time/TimeBits';
import { ABSENCE_STATUS_VARIANT, awayReasonKey, ERP_STALE, hrTimePath, monthOf } from '../_time/time-ui';
import { useHrSend, useHrTimeT } from '../_time/use-hr-time';
import { RequestLeaveModal } from './RequestLeaveModal';

type LeaveRequest = TeamAvailability['requests'][number];
type Asking = { act: 'approve' | 'reject'; request: LeaveRequest } | { act: 'cancel'; absence: AbsenceView };
type Notice = { tone: 'success' | 'error'; text: string } | null;
const TONE = { approve: 'info', reject: 'danger', cancel: 'warning' } as const;

export function TeamClient({ today, initialMonth }: { today: string; initialMonth: string }) {
    const t = useHrTimeT();
    const send = useHrSend();
    const [month, setMonth] = useState(initialMonth);
    const team = useTenantSWR<TeamAvailability>(hrTimePath.availability(month));
    const mine = useTenantSWR<MyLeave>(hrTimePath.myLeave);
    const [asking, setAsking] = useState<Asking | null>(null);
    const [lastAsked, setLastAsked] = useState<Asking | null>(null);
    const [requesting, setRequesting] = useState(false);
    const [notice, setNotice] = useState<Notice>(null);
    // The dialog keeps its words while it closes.
    const question = asking ?? lastAsked;

    useEffect(() => {
        const sync = () => setMonth(monthOf(new URLSearchParams(window.location.search).get('month'), today));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, [today]);

    const go = useCallback(
        (next: string) => {
            const url = new URL(window.location.href);
            if (next === today.slice(0, 7)) url.searchParams.delete('month');
            else url.searchParams.set('month', next);
            window.history.replaceState(window.history.state, '', url.toString());
            setMonth(next);
        },
        [today],
    );
    const ask = (next: Asking) => {
        setNotice(null);
        setAsking(next);
        setLastAsked(next);
    };
    const reread = () => {
        void team.mutate();
        void mine.mutate();
    };

    async function act(what: Asking) {
        const failed = t(`erp.hrTime.absences.failed.${what.act}`);
        const result =
            what.act === 'cancel'
                ? await send(hrTimePath.cancelAbsence(what.absence.id), { expectedVersion: what.absence.version }, failed)
                : await send(
                      hrTimePath.decideAbsence(what.request.absenceId),
                      { approve: what.act === 'approve', expectedVersion: what.request.version },
                      failed,
                  );
        if (result.ok) setNotice({ tone: 'success', text: t(`erp.hrTime.absences.done.${what.act}`) });
        else setNotice({ tone: 'error', text: result.reason === ERP_STALE ? t('erp.hrTime.common.stale') : result.message });
        reread();
    }

    const myLeave = mine.data;
    return (
        <div className="space-y-section">
            <PageHeader
                title={t('erp.hrTime.team.title')}
                description={t('erp.hrTime.team.description')}
                actions={
                    myLeave?.employment ? (
                        <Button variant="primary" size="sm" icon={<Plus />} onClick={() => setRequesting(true)} id="hr-leave-request">
                            {t('erp.hrTime.team.add')}
                        </Button>
                    ) : undefined
                }
            />
            {notice && (
                <InlineNotice variant={notice.tone} id="hr-team-notice">
                    {notice.text}
                </InlineNotice>
            )}

            <Section id="hr-team-requests" title={t('erp.hrTime.team.requests')} failed={Boolean(team.error) && !team.data} loading={!team.data}>
                {team.data && team.data.requests.length === 0 && (
                    <EmptyState size="sm" variant="no-records" title={t('erp.hrTime.team.noRequests')} description={t('erp.hrTime.team.noRequestsHint')} />
                )}
                {team.data && team.data.requests.length > 0 && (
                    <ul className="divide-y divide-border-subtle">
                        {team.data.requests.map((request) => (
                            <li key={request.absenceId} className="flex flex-wrap items-center justify-between gap-compact py-3">
                                <div className="min-w-0 text-sm" id={`hr-request-${request.absenceId}`}>
                                    <p className="font-medium text-content-default">{request.employeeName ?? t('erp.hrTime.team.unnamed')}</p>
                                    <p className="text-content-muted">
                                        {t('erp.hrTime.team.requestLine', {
                                            kind: t(awayReasonKey(request.absenceKind)),
                                            dates: daysText(request.startsOn, request.endsOn),
                                            days: request.workingDays,
                                        })}
                                    </p>
                                </div>
                                <div className="flex flex-wrap gap-compact">
                                    <Button variant="secondary" size="sm" aria-describedby={`hr-request-${request.absenceId}`} onClick={() => ask({ act: 'approve', request })}>
                                        {t('erp.hrTime.absences.act.approve')}
                                    </Button>
                                    <Button variant="secondary" size="sm" aria-describedby={`hr-request-${request.absenceId}`} onClick={() => ask({ act: 'reject', request })}>
                                        {t('erp.hrTime.absences.act.reject')}
                                    </Button>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </Section>

            <Section id="hr-team-mine" title={t('erp.hrTime.team.mine')} failed={Boolean(mine.error) && !myLeave} loading={!myLeave}>
                {myLeave && !myLeave.employment && (
                    <EmptyState size="sm" variant="no-records" title={t('erp.hrTime.team.noEmployment')} description={t('erp.hrTime.team.noEmploymentHint')} />
                )}
                {myLeave?.balance && <BalanceFigures balance={myLeave.balance} />}
                {myLeave?.employment && myLeave.absences.length === 0 && <p className="text-sm text-content-muted">{t('erp.hrTime.team.nothingMine')}</p>}
                {myLeave && myLeave.absences.length > 0 && (
                    <ul className="divide-y divide-border-subtle">
                        {myLeave.absences.map((absence) => (
                            <li key={absence.id} className="flex flex-wrap items-center justify-between gap-compact py-3">
                                <div className="flex min-w-0 flex-wrap items-center gap-compact text-sm">
                                    <span id={`hr-mine-${absence.id}`}>
                                        {t('erp.hrTime.team.requestLine', {
                                            kind: t(awayReasonKey(absence.absenceKind)),
                                            dates: daysText(absence.startsOn, absence.endsOn),
                                            days: absence.workingDays,
                                        })}
                                    </span>
                                    <StatusBadge variant={ABSENCE_STATUS_VARIANT[absence.absenceStatus]} size="sm">
                                        {t(`erp.hrTime.absenceStatus.${absence.absenceStatus}`)}
                                    </StatusBadge>
                                </div>
                                {absence.can.cancel && (
                                    <Button variant="ghost" size="sm" aria-describedby={`hr-mine-${absence.id}`} onClick={() => ask({ act: 'cancel', absence })}>
                                        {t('erp.hrTime.absences.act.cancel')}
                                    </Button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </Section>

            <Section
                id="hr-team-away"
                title={t('erp.hrTime.team.away')}
                failed={Boolean(team.error) && !team.data}
                loading={!team.data}
                aside={<MonthNavigator month={month} onChange={go} />}
            >
                {team.data && team.data.members.length === 0 && (
                    <EmptyState size="sm" variant="no-records" title={t('erp.hrTime.team.noTeam')} description={t('erp.hrTime.team.noTeamHint')} />
                )}
                {team.data && team.data.members.length > 0 && (
                    <dl className="divide-y divide-border-subtle text-sm">
                        {team.data.members.map((member) => (
                            <div key={member.employmentId} className="grid grid-cols-1 gap-x-4 gap-y-1 py-3 md:grid-cols-[14rem_1fr]">
                                <dt className="font-medium text-content-default">{member.employeeName ?? t('erp.hrTime.team.unnamed')}</dt>
                                <dd className="text-content-muted">
                                    {member.away.length === 0
                                        ? t('erp.hrTime.team.notAway')
                                        : member.away.map((days) => daysText(days.startsOn, days.endsOn)).join('; ')}
                                </dd>
                            </div>
                        ))}
                    </dl>
                )}
            </Section>

            {question && (
                <ConfirmDialog
                    showModal={asking !== null}
                    setShowModal={(next) => {
                        if (!next) setAsking(null);
                    }}
                    tone={TONE[question.act]}
                    title={t(`erp.hrTime.absences.ask.${question.act}`)}
                    description={questionText(t, question)}
                    confirmLabel={t(`erp.hrTime.absences.confirm.${question.act}`)}
                    cancelLabel={t('erp.hrTime.common.goBack')}
                    onConfirm={() => act(question)}
                    onCancel={() => setAsking(null)}
                />
            )}
            {requesting && (
                <RequestLeaveModal
                    onClose={() => setRequesting(false)}
                    onDone={() => {
                        setRequesting(false);
                        setNotice({ tone: 'success', text: t('erp.hrTime.team.requested') });
                        reread();
                    }}
                />
            )}
        </div>
    );
}

function questionText(t: ReturnType<typeof useHrTimeT>, question: Asking): string {
    if (question.act === 'cancel') {
        return t('erp.hrTime.team.askCancel', { days: daysText(question.absence.startsOn, question.absence.endsOn) });
    }
    const { request, act } = question;
    return t(`erp.hrTime.absences.askHint.${act}`, {
        person: request.employeeName ?? t('erp.hrTime.team.unnamed'),
        days: daysText(request.startsOn, request.endsOn),
    });
}

function Section({
    id,
    title,
    aside,
    failed,
    loading,
    children,
}: {
    id: string;
    title: string;
    aside?: ReactNode;
    failed: boolean;
    loading: boolean;
    children: ReactNode;
}) {
    const t = useHrTimeT();
    return (
        <Card as="section" aria-labelledby={`${id}-heading`} id={id} className="space-y-default">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Heading level={2} id={`${id}-heading`}>
                    {title}
                </Heading>
                {aside}
            </div>
            {failed && <InlineNotice variant="error">{t('erp.hrTime.common.loadFailed')}</InlineNotice>}
            {!failed && loading && <p className="text-sm text-content-muted">{t('erp.hrTime.common.reading')}</p>}
            {children}
        </Card>
    );
}
