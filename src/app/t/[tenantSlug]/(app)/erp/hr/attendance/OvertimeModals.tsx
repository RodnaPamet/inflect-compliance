'use client';

/** The two acts on overtime (Inflect Business P32.3): why a shift's overtime was worked, and the answer for what a month found. */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { formatDate, formatDateRange, formatMonthYear } from '@inflect/ui/lib/format-date';
import { OVERTIME_CASES, OVERTIME_PERSON_STATEMENTS, type OvertimeFinding, type OvertimePersonStatement } from '@/lib/erp/hr/labour-limits';
import type { OvertimePersonView, OvertimeShiftView } from '@/lib/erp/hr/labour-wire';
import { DayField } from '../DayField';
import { HrDialog } from '../HrDialog';
import { hrTimePath } from '../_time/time-ui';
import { useDurationText, useHrTimeT } from '../_time/use-hr-time';
import { useHrSend } from '../use-hr-ui';

export function FindingItems({ findings }: { findings: readonly OvertimeFinding[] }) {
    const t = useHrTimeT();
    const duration = useDurationText();
    return (
        <ul className="list-disc space-y-tight pl-5 text-sm" data-testid="hr-overtime-findings">
            {findings.map((f) => (
                <li key={`${f.code}-${f.from}-${f.day}`}>
                    {t(`erp.labourLimits.finding.${f.code}`, {
                        day: formatDate(f.day),
                        days: f.from === f.to ? formatDate(f.from) : formatDateRange(f.from, f.to),
                        used: duration(f.minutes ?? 0),
                        limit: duration(f.limitMinutes ?? 0),
                    })}
                </li>
            ))}
        </ul>
    );
}

/** Answers for the findings on screen. Ones that changed are shown again before they can be answered for. */
export function AnswerOvertimeModal({ person, month, onReread, onClose }: { person: OvertimePersonView; month: string; onReread: () => void; onClose: () => void }) {
    const t = useHrTimeT();
    const send = useHrSend();
    const [reason, setReason] = useState('');
    const [seen, setSeen] = useState(person);
    const [rereading, setRereading] = useState(false);
    if (rereading && person !== seen) {
        setSeen(person);
        setRereading(false);
    }
    return (
        <HrDialog
            id="hr-overtime-answer-form"
            title={t('erp.labourLimits.answer.title', { month: formatMonthYear(`${month}-01`) })}
            description={t('erp.labourLimits.answer.description')}
            submitLabel={t('erp.labourLimits.answer.submit')}
            blocked={!person.can.acknowledge || seen.findings.length === 0}
            version={seen.acknowledgement?.recordNo ?? 0}
            send={(expectedNo) =>
                reason.trim() === ''
                    ? t('erp.labourLimits.answer.reasonMissing')
                    : send(hrTimePath.answerOvertime(month, seen.employmentId), { findingsHash: seen.findingsHash, reason: reason.trim(), expectedNo })
            }
            onDone={() => {
                onReread();
                onClose();
            }}
            onReread={() => {
                setRereading(true);
                onReread();
            }}
            onClose={onClose}
        >
            <FindingItems findings={seen.findings} />
            <FormField label={t('erp.labourLimits.answer.reason')} required description={t('erp.labourLimits.answer.reasonHint')}>
                <Textarea id="hr-overtime-answer-reason" rows={4} value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
            </FormField>
        </HrDialog>
    );
}

export function OvertimeCaseModal({ shift, enforced, onReread, onClose }: { shift: OvertimeShiftView; enforced: boolean; onReread: () => void; onClose: () => void }) {
    const t = useHrTimeT();
    const send = useHrSend();
    const [draft, setDraft] = useState(() => ({
        overtimeCase: shift.stated ? String(shift.stated.overtimeCase) : '',
        orderNumber: shift.stated?.orderNumber ?? '',
        orderedOn: shift.stated?.orderedOn ?? '',
        person: (shift.stated?.person ?? '') as OvertimePersonStatement | '',
        agreedOn: shift.stated?.agreedOn ?? '',
        restDayOn: shift.stated?.restDayOn ?? '',
    }));
    const set = (change: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...change }));
    const asksRest = shift.restDayMinutes > 0 || draft.restDayOn !== '';

    function missing(): string | null {
        if (!draft.overtimeCase) return t('erp.labourLimits.caseForm.caseMissing');
        if (draft.orderNumber.trim() === '' || !draft.orderedOn) return t('erp.labourLimits.caseForm.orderMissing');
        if (!draft.person) return t('erp.labourLimits.caseForm.personMissing');
        if (draft.person === 'AGREED_IN_WRITING' && !draft.agreedOn) return t('erp.labourLimits.caseForm.agreedMissing');
        return null;
    }

    return (
        <HrDialog
            id="hr-overtime-case"
            title={t('erp.labourLimits.caseForm.title', { day: formatDate(shift.workedOn) })}
            description={t(enforced ? 'erp.labourLimits.caseForm.description' : 'erp.labourLimits.caseForm.descriptionBefore')}
            submitLabel={t('erp.labourLimits.caseForm.submit')}
            size="lg"
            version={shift.caseNo}
            send={(expectedNo) =>
                missing() ??
                send(hrTimePath.overtimeCase(shift.shiftId), {
                    overtimeCase: Number(draft.overtimeCase),
                    orderNumber: draft.orderNumber.trim(),
                    orderedOn: draft.orderedOn,
                    person: draft.person,
                    agreedOn: draft.person === 'AGREED_IN_WRITING' ? draft.agreedOn : null,
                    restDayOn: draft.restDayOn || null,
                    expectedNo,
                })
            }
            onDone={() => {
                onReread();
                onClose();
            }}
            onReread={onReread}
            onClose={onClose}
        >
            <Choices
                legend={t('erp.labourLimits.caseForm.case')}
                idPrefix="hr-overtime-case"
                value={draft.overtimeCase}
                onChange={(overtimeCase) => set({ overtimeCase })}
                options={OVERTIME_CASES.map((n) => ({ value: String(n), label: t(`erp.labourLimits.case.${n}`) }))}
            />
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <FormField label={t('erp.labourLimits.caseForm.orderNumber')} required>
                    <Input id="hr-overtime-order" value={draft.orderNumber} maxLength={100} onChange={(e) => set({ orderNumber: e.target.value })} autoComplete="off" />
                </FormField>
                <DayField id="hr-overtime-ordered-on" label={t('erp.labourLimits.caseForm.orderedOn')} value={draft.orderedOn} onChange={(orderedOn) => set({ orderedOn })} required />
            </div>
            <Choices
                legend={t('erp.labourLimits.caseForm.person')}
                hint={t('erp.labourLimits.caseForm.personHint')}
                idPrefix="hr-overtime-person"
                value={draft.person}
                onChange={(person) => set({ person: person as OvertimePersonStatement })}
                options={OVERTIME_PERSON_STATEMENTS.map((p) => ({ value: p, label: t(`erp.labourLimits.person.${p}`) }))}
            />
            {draft.person === 'AGREED_IN_WRITING' && (
                <DayField id="hr-overtime-agreed-on" label={t('erp.labourLimits.caseForm.agreedOn')} value={draft.agreedOn} onChange={(agreedOn) => set({ agreedOn })} required />
            )}
            {asksRest && (
                <DayField
                    id="hr-overtime-rest-on"
                    label={t('erp.labourLimits.caseForm.restDayOn')}
                    description={t('erp.labourLimits.caseForm.restDayHint')}
                    value={draft.restDayOn}
                    onChange={(restDayOn) => set({ restDayOn })}
                />
            )}
        </HrDialog>
    );
}

/** One of a few sentences long enough to wrap on a phone. */
function Choices({ legend, hint, idPrefix, value, onChange, options }: {
    legend: string;
    hint?: string;
    idPrefix: string;
    value: string;
    onChange: (value: string) => void;
    options: ReadonlyArray<{ value: string; label: string }>;
}) {
    return (
        <div className="space-y-tight">
            <p className="text-sm font-medium text-content-default" id={`${idPrefix}-legend`}>
                {legend}
            </p>
            {hint && <p className="text-xs text-content-muted">{hint}</p>}
            <RadioGroup value={value} onValueChange={onChange} className="space-y-tight" aria-labelledby={`${idPrefix}-legend`}>
                {options.map((o) => (
                    <label key={o.value} className="flex cursor-pointer items-start gap-tight text-sm text-content-default">
                        <RadioGroupItem value={o.value} id={`${idPrefix}-${o.value}`} className="mt-0.5 shrink-0" />
                        <span className="min-w-0">{o.label}</span>
                    </label>
                ))}
            </RadioGroup>
        </div>
    );
}
