'use client';

/**
 * What the employment register has to be told, and where each record of it
 * stands (Inflect Business P22.2). A refused record stays beside the one that
 * answers it: both are what happened.
 *
 * Every button is one the server's `can` offers. None of them sends anything
 * to НАП; a person takes the record to the portal and records the answer here.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { EmploymentDetail, EmploymentEventView, HrAccess, SubmissionView } from '@/lib/erp/hr/wire';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { DeadlineCell } from '../DeadlineCell';
import { Facts, type Fact } from '../Facts';
import { EVENT_STATUS_VARIANT, offeredActs, prepareRefusalKey, SUBMISSION_STATUS_VARIANT, type RecordAct } from '../hr-ui';
import { useHrT, type HrTranslate } from '../use-hr-ui';
import { DiscardEventModal, EscalationModal, PrescriptionModal } from './EmploymentActModals';
import { PreparedRecordModal } from './PreparedRecordModal';
import { PrepareRecordModal } from './PrepareRecordModal';
import { SubmissionStepModal } from './SubmissionStepModal';

type Open =
    | { kind: 'step'; eventId: string; submissionId: string; act: RecordAct }
    | { kind: 'prepare' | 'escalate' | 'prescribe' | 'discard'; eventId: string }
    | { kind: 'record'; submission: SubmissionView }
    | null;

/** What the register takes and no file here carries, or what it does not take at all. */
const LIMITS = ['start', 'office', 'employerChange', 'deletion', 'trips', 'inspectorate', 'management'] as const;

export function RegisterPanel({ detail, access, onReread }: { detail: EmploymentDetail; access: HrAccess; onReread: () => void }) {
    const t = useHrT();
    const [open, setOpen] = useState<Open>(null);
    const close = () => setOpen(null);
    const done = () => {
        close();
        onReread();
    };
    const event = open && open.kind !== 'record' ? detail.events.find((e) => e.id === open.eventId) : undefined;
    const submission = open?.kind === 'step' ? event?.submissions.find((s) => s.id === open.submissionId) : undefined;
    return (
        <div className="space-y-default">
            <p className="text-sm text-content-muted">{t('erp.hr.register.manualHint')}</p>
            {!access.handoffOpen && (
                <InlineNotice variant="info" id="erp-hr-handoff-paused">
                    {t('erp.hr.handoffPaused')}
                </InlineNotice>
            )}
            {detail.events.length === 0 ? (
                <EmptyState title={t('erp.hr.register.noEvents')} description={t('erp.hr.register.noEventsHint')} />
            ) : (
                <ul className="space-y-default">
                    {detail.events.map((e) => (
                        <EventCard key={e.id} event={e} access={access} onOpen={setOpen} />
                    ))}
                </ul>
            )}
            {event && submission && open?.kind === 'step' && (
                <SubmissionStepModal
                    event={event}
                    submission={submission}
                    act={open.act}
                    handoffOpen={access.handoffOpen}
                    scheduledStartOn={detail.scheduledStartOn}
                    onDone={done}
                    onReread={onReread}
                    onClose={close}
                />
            )}
            {event && open?.kind === 'escalate' && <EscalationModal event={event} onDone={done} onReread={onReread} onClose={close} />}
            {event && open?.kind === 'discard' && <DiscardEventModal event={event} onDone={done} onReread={onReread} onClose={close} />}
            {event && open?.kind === 'prepare' && <PrepareRecordModal event={event} onDone={done} onReread={onReread} onClose={close} />}
            {event && open?.kind === 'prescribe' && <PrescriptionModal event={event} onDone={done} onReread={onReread} onClose={close} />}
            {open?.kind === 'record' && <PreparedRecordModal submission={open.submission} onClose={close} />}
            <section className="space-y-tight" aria-labelledby="erp-register-not-filed" id="erp-register-limits">
                <Heading level={3} id="erp-register-not-filed">{t('erp.registerFile.limits.title')}</Heading>
                <ul className="list-disc space-y-tight pl-5 text-sm text-content-muted">
                    {LIMITS.map((l) => <li key={l}>{t(`erp.registerFile.limits.${l}`)}</li>)}
                </ul>
            </section>
        </div>
    );
}

function EventCard({ event, access, onOpen }: { event: EmploymentEventView; access: HrAccess; onOpen: (open: Open) => void }) {
    const t = useHrT();
    const submissions = [...event.submissions].sort((a, b) => b.attempt - a.attempt);

    return (
        <li className={cn(cardVariants(), 'space-y-default')} id={`erp-hr-event-${event.id}`}>
            <div className="flex flex-wrap items-center gap-tight">
                <Heading level={3}>{t(`erp.hr.eventKind.${event.eventKind}`)}</Heading>
                <StatusBadge variant={EVENT_STATUS_VARIANT[event.status]} size="sm">
                    {t(`erp.hr.eventStatus.${event.status}`)}
                </StatusBadge>
            </div>
            <Facts
                items={[
                    { label: t('erp.hr.register.submitBy'), value: <DeadlineCell dueOn={event.submitBy} state={event.correctBy ? null : event.deadlineState} /> },
                    ...(event.correctBy ? [{ label: t('erp.hr.register.correctBy'), value: <DeadlineCell dueOn={event.correctBy} state={event.deadlineState} /> }] : []),
                    { label: t('erp.hr.field.occurredOn'), value: formatDate(event.occurredOn) },
                    { label: t('erp.hr.field.effectiveOn'), value: formatDate(event.effectiveOn) },
                    ...(event.contractRevision === null ? [] : [{ label: t('erp.hr.register.contract'), value: t('erp.hr.contract.version', { revision: event.contractRevision }) }]),
                    ...(event.terminationGround ? [{ label: t('erp.hr.field.terminationGround'), value: t(`erp.hr.ground.${event.terminationGround}`) }] : []),
                    ...(event.escalationReference ? [{ label: t('erp.hr.field.escalationReference'), value: event.escalationReference }] : []),
                    ...(event.prescriptionNumber ? [{ label: t('erp.registerFile.prescription.number'), value: event.prescriptionNumber }] : []),
                    ...(event.prescriptionOn ? [{ label: t('erp.registerFile.prescription.day'), value: formatDate(event.prescriptionOn) }] : []),
                ]}
            />
            {event.correctBy && (
                <InlineNotice variant="warning" id={`erp-hr-correct-${event.id}`}>
                    {t('erp.hr.register.correctionOwed')}
                </InlineNotice>
            )}
            {access.manage && event.status === 'OPEN' && event.prepareRefusal && prepareRefusalKey(event.prepareRefusal) !== 'RECORD_UNDER_WAY' && (
                <InlineNotice variant="warning" id={`erp-hr-prepare-refusal-${event.id}`}>
                    {t(`erp.hr.prepareRefusal.${prepareRefusalKey(event.prepareRefusal)}`)}
                </InlineNotice>
            )}
            {event.can.prescribe && event.deadlineState === 'LATE' && event.prescriptionNumber === null && (
                <InlineNotice variant="warning" id={`erp-hr-late-${event.id}`} title={t('erp.registerFile.late.title')}>
                    {t('erp.registerFile.late.office')}
                </InlineNotice>
            )}
            {(event.can.prepare || event.can.escalate || event.can.prescribe || event.can.cancel) && (
                <div className="flex flex-wrap gap-tight">
                    {event.can.prepare && (
                        <Button variant="secondary" size="sm" onClick={() => onOpen({ kind: 'prepare', eventId: event.id })} id={`erp-hr-prepare-${event.id}`}>
                            {/* On an event already registered the next record corrects the accepted one. */}
                            {t(event.status === 'REGISTERED' ? 'erp.hr.register.prepareCorrection' : 'erp.hr.register.prepare')}
                        </Button>
                    )}
                    {event.can.escalate && (
                        <Button variant="secondary" size="sm" onClick={() => onOpen({ kind: 'escalate', eventId: event.id })} id={`erp-hr-escalate-${event.id}`}>
                            {t('erp.hr.escalate.open')}
                        </Button>
                    )}
                    {event.can.prescribe && (
                        <Button variant="secondary" size="sm" onClick={() => onOpen({ kind: 'prescribe', eventId: event.id })} id={`erp-hr-prescribe-${event.id}`}>
                            {t('erp.registerFile.prescription.open')}
                        </Button>
                    )}
                    {event.can.cancel && (
                        <Button variant="destructive" size="sm" onClick={() => onOpen({ kind: 'discard', eventId: event.id })} id={`erp-hr-discard-${event.id}`}>
                            {t('erp.hr.discardEvent.submit')}
                        </Button>
                    )}
                </div>
            )}
            {submissions.length === 0 ? (
                <p className="text-sm text-content-muted">{t('erp.hr.register.notPrepared')}</p>
            ) : (
                <ul className="divide-y divide-border-subtle border-t border-border-subtle">
                    {submissions.map((s) => (
                        <SubmissionRow
                            key={s.id}
                            submission={s}
                            access={access}
                            onAct={(act) => onOpen({ kind: 'step', eventId: event.id, submissionId: s.id, act })}
                            onRead={() => onOpen({ kind: 'record', submission: s })}
                        />
                    ))}
                </ul>
            )}
        </li>
    );
}

function submissionFacts(t: HrTranslate, s: SubmissionView): Fact[] {
    const day = (label: string, value: string | null): Fact[] => (value ? [{ label: t(label), value: formatDate(value) }] : []);
    const text = (label: string, value: string | null): Fact[] => (value ? [{ label: t(label), value }] : []);
    return [
        ...day('erp.hr.register.submitBy', s.submitBy),
        ...text('erp.hr.register.preparedBy', s.preparedByName),
        ...text('erp.hr.register.approvedBy', s.approvedByName),
        ...day('erp.hr.register.handedOff', s.handedOffAt),
        ...text('erp.hr.field.portalReference', s.portalReference),
        ...day('erp.hr.field.receivedOn', s.receivedOn),
        ...text('erp.hr.field.protocolReference', s.protocolReference),
        ...day('erp.hr.field.protocolOn', s.protocolOn),
        ...(s.protocolSha256 ? [{ label: t('erp.hr.field.protocolSha256'), value: <span className="break-all font-mono text-xs">{s.protocolSha256}</span> }] : []),
        ...day('erp.hr.field.employeeCopyOn', s.employeeCopyOn),
    ];
}

function outcomeKey(s: SubmissionView): string | null {
    if (!s.outcomeCode) return null;
    return s.status === 'CANCELLED' ? `erp.hr.cancelCode.${s.outcomeCode}` : `erp.hr.refusalCode.${s.outcomeCode}`;
}

function SubmissionRow({ submission: s, access, onAct, onRead }: { submission: SubmissionView; access: HrAccess; onAct: (act: RecordAct) => void; onRead: () => void }) {
    const t = useHrT();
    const acts = offeredActs(s, access.handoffOpen);
    const outcome = outcomeKey(s);
    return (
        <li className="space-y-compact py-3" id={`erp-hr-submission-${s.id}`}>
            <div className="flex flex-wrap items-center gap-tight">
                <span className="text-sm font-medium text-content-default">
                    {s.correctsAttempt === null
                        ? t(`erp.hr.submissionKind.${s.submissionKind}`, { attempt: s.attempt })
                        : t(`erp.hr.submissionAnswers.${s.submissionKind}`, { attempt: s.attempt, former: s.correctsAttempt })}
                </span>
                <StatusBadge variant={SUBMISSION_STATUS_VARIANT[s.status]} size="sm">
                    {t(`erp.hr.submissionStatus.${s.status}`)}
                </StatusBadge>
            </div>
            <Facts items={submissionFacts(t, s)} />
            {outcome && (
                <InlineNotice variant={s.status === 'REJECTED' ? 'error' : 'info'} title={t(outcome)} id={`erp-hr-outcome-${s.id}`}>
                    <span className="block space-y-1">
                        {s.registerRefusalText && <span className="block whitespace-pre-wrap">{s.registerRefusalText}</span>}
                        {s.registerRefusalTextWithheld && <span className="block">{t('erp.hr.register.detailWithheld')}</span>}
                        {s.remediateBy && <span className="block">{t('erp.hr.register.remediateBy', { day: formatDate(s.remediateBy) })}</span>}
                    </span>
                </InlineNotice>
            )}
            {s.status === 'VALIDATED' && access.approve && !s.can.APPROVE && <p className="text-sm text-content-muted">{t('erp.hr.register.approveByAnother')}</p>}
            <div className="flex flex-wrap gap-tight">
                {acts.map((act) => (
                    <Button
                        key={act}
                        variant={act === 'CANCEL' ? 'destructive' : 'secondary'}
                        size="sm"
                        onClick={() => onAct(act)}
                        id={`erp-hr-act-${act}-${s.id}`}
                    >
                        {t(`erp.hr.act.${act}.button`)}
                    </Button>
                ))}
                {access.payroll && (
                    <Button variant="ghost" size="sm" onClick={onRead} id={`erp-hr-record-${s.id}`}>
                        {t('erp.hr.record.open')}
                    </Button>
                )}
            </div>
        </li>
    );
}
