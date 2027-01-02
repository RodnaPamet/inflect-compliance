'use client';

/** One person's overtime in a month (Inflect Business P32.3): what it found, who answered, and why each shift's overtime was worked. */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { OVERTIME_LIMITS } from '@/lib/erp/hr/labour-limits';
import type { OvertimePersonView, OvertimeShiftView } from '@/lib/erp/hr/labour-wire';
import { Facts } from '../Facts';
import { shiftTimes } from '../_time/time-ui';
import { useDurationText, useHrTimeT } from '../_time/use-hr-time';
import type { OvertimeStanding } from './OvertimePeopleTable';
import { AnswerOvertimeModal, FindingItems, OvertimeCaseModal } from './OvertimeModals';

export function OvertimeSheet({ person, month, enforced, standing, onReread, onClose }: {
    person: OvertimePersonView;
    month: string;
    enforced: boolean;
    standing: OvertimeStanding;
    onReread: () => void;
    onClose: () => void;
}) {
    const t = useHrTimeT();
    const duration = useDurationText();
    const [answering, setAnswering] = useState(false);
    const [caseOf, setCaseOf] = useState<string | null>(null);
    const title = person.employeeName ?? person.employmentNumber;
    const { use, findings, acknowledgement } = person;
    const of = (used: number, limit: number) => t('erp.labourLimits.use.of', { used: duration(used), limit: duration(limit) });
    const asked = person.shifts.find((s) => s.shiftId === caseOf);
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={person.employmentNumber} />
            <Sheet.Body>
                <div className="space-y-section" data-testid="hr-overtime-sheet">
                    {findings.length > 0 && (
                        <section className="space-y-compact" aria-labelledby="hr-overtime-findings-heading">
                            <div className="flex flex-wrap items-center justify-between gap-compact">
                                <Heading level={3} id="hr-overtime-findings-heading">
                                    {t('erp.labourLimits.findings')}
                                </Heading>
                                {person.can.acknowledge && standing !== 'answered' && (
                                    <Button variant="secondary" size="sm" onClick={() => setAnswering(true)} id="hr-overtime-answer">
                                        {t('erp.labourLimits.answer.open')}
                                    </Button>
                                )}
                            </div>
                            <FindingItems findings={findings} />
                            {standing === 'waiting' && (
                                <InlineNotice variant="warning" id="hr-overtime-waiting">
                                    {t(acknowledgement ? 'erp.labourLimits.answer.again' : 'erp.labourLimits.answer.waiting')}
                                    {person.can.needsCase && ` ${t('erp.labourLimits.answer.needsCase')}`}
                                </InlineNotice>
                            )}
                            {acknowledgement && (
                                <p className="break-words text-sm text-content-muted" id="hr-overtime-answered">
                                    {t('erp.labourLimits.answer.given', {
                                        who: acknowledgement.byName ?? t('erp.hr.common.nameUnknown'),
                                        when: formatDateTime(acknowledgement.at),
                                        reason: acknowledgement.reason,
                                    })}
                                </p>
                            )}
                        </section>
                    )}
                    <section className="space-y-compact" aria-labelledby="hr-overtime-use-heading">
                        <Heading level={3} id="hr-overtime-use-heading">
                            {t('erp.labourLimits.use.heading')}
                        </Heading>
                        <Facts
                            items={[
                                { label: t('erp.labourLimits.use.month'), value: of(use.monthMinutes, OVERTIME_LIMITS.MONTH) },
                                { label: t('erp.labourLimits.use.night'), value: of(use.monthNightMinutes, OVERTIME_LIMITS.MONTH_NIGHT) },
                                { label: t('erp.labourLimits.use.week'), value: of(use.weekMinutes, OVERTIME_LIMITS.WEEK) },
                                { label: t('erp.labourLimits.use.weekNight'), value: of(use.weekNightMinutes, OVERTIME_LIMITS.WEEK_NIGHT) },
                                { label: t('erp.labourLimits.use.twoDays'), value: of(use.twoDaysMinutes, OVERTIME_LIMITS.TWO_DAYS) },
                                { label: t('erp.labourLimits.use.twoDaysNight'), value: of(use.twoDaysNightMinutes, OVERTIME_LIMITS.TWO_DAYS_NIGHT) },
                                { label: t('erp.labourLimits.use.year'), value: of(use.yearMinutes, use.yearLimitMinutes) },
                                ...(use.outsideLimitsMinutes > 0 ? [{ label: t('erp.labourLimits.use.outside'), value: duration(use.outsideLimitsMinutes) }] : []),
                            ]}
                        />
                    </section>
                    <section className="space-y-compact" aria-labelledby="hr-overtime-shifts-heading">
                        <Heading level={3} id="hr-overtime-shifts-heading">
                            {t('erp.labourLimits.shifts')}
                        </Heading>
                        <ul className="divide-y divide-border-subtle">
                            {person.shifts.map((s) => (
                                <ShiftItem key={s.shiftId} shift={s} mayRecord={person.can.recordCase} onRecord={() => setCaseOf(s.shiftId)} />
                            ))}
                        </ul>
                    </section>
                </div>
            </Sheet.Body>
            {answering && (
                <AnswerOvertimeModal person={person} month={month} onReread={onReread} onClose={() => setAnswering(false)} />
            )}
            {asked && <OvertimeCaseModal shift={asked} enforced={enforced} onReread={onReread} onClose={() => setCaseOf(null)} />}
        </Sheet>
    );
}

function ShiftItem({ shift, mayRecord, onRecord }: { shift: OvertimeShiftView; mayRecord: boolean; onRecord: () => void }) {
    const t = useHrTimeT();
    const duration = useDurationText();
    const { stated } = shift;
    const kinds = (['workingDayMinutes', 'restDayMinutes', 'holidayMinutes', 'nightMinutes'] as const).filter((k) => shift[k] > 0);
    return (
        <li className="flex flex-wrap items-start justify-between gap-compact py-compact text-sm" data-testid="hr-overtime-shift">
            <div className="min-w-0 space-y-tight">
                <p className="font-medium text-content-default">
                    {formatDate(shift.workedOn)}, <span className="tabular-nums">{shiftTimes(shift)}</span>
                </p>
                <p className="text-content-muted">{kinds.map((k) => t(`erp.labourLimits.kind.${k}`, { time: duration(shift[k]) })).join(', ')}</p>
                {stated ? (
                    <>
                        <p className="break-words">{t(`erp.labourLimits.case.${stated.overtimeCase}`)}</p>
                        <p className="break-words text-content-muted">
                            {[
                                t('erp.labourLimits.order', { number: stated.orderNumber, day: formatDate(stated.orderedOn) }),
                                ...(stated.person === 'AGREED_IN_WRITING' && stated.agreedOn ? [t('erp.labourLimits.agreed', { day: formatDate(stated.agreedOn) })] : []),
                                ...(stated.person === 'NOT_ALLOWED' ? [t('erp.labourLimits.person.NOT_ALLOWED')] : []),
                                ...(stated.restDayOn ? [t('erp.labourLimits.restGiven', { day: formatDate(stated.restDayOn) })] : []),
                            ].join(' ')}
                        </p>
                    </>
                ) : (
                    <p className="text-content-muted">{t('erp.labourLimits.noCase')}</p>
                )}
            </div>
            {mayRecord && (
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={onRecord}
                    aria-label={t(stated ? 'erp.labourLimits.caseForm.changeNamed' : 'erp.labourLimits.caseForm.openNamed', { day: formatDate(shift.workedOn) })}
                >
                    {t(stated ? 'erp.labourLimits.caseForm.change' : 'erp.labourLimits.caseForm.open')}
                </Button>
            )}
        </li>
    );
}
