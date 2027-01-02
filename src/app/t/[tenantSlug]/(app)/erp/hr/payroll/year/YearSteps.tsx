'use client';

/** The steps of a settlement and of a statement (Inflect Business P32.3): approve, put aside, and what became of the money. */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import type { YearOverview, YearSettlementView } from '@/app-layer/usecases/erp/hr/year-end/views';
import { YEAR_DISCARD_CODES } from '@/lib/erp/hr/year-end/contract';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ChoiceField } from '../../../tax/fields';
import { DayField } from '../../DayField';
import { HrDialog } from '../../HrDialog';
import { useHrSend } from '../../use-hr-ui';
import { Acknowledge } from '../[runId]/Acknowledge';
import { decimalUnits } from '../payroll-ui';
import { usePayrollWords } from '../use-payroll';
import { differenceKey, settlementPath } from './year-ui';
import { SettlementBody } from './YearPerson';

export interface YearStepProps {
    onClose: () => void;
    onReread: () => void;
    onDone: () => void;
}

/** Each warning accepted by its own tick. */
export function AcceptWarnings({ codes, prefix, accepted, onChange }: { codes: readonly string[]; prefix: 'finding' | 'statement.warning'; accepted: readonly string[]; onChange: (next: readonly string[]) => void }) {
    const { t } = usePayrollWords();
    if (codes.length === 0) return null;
    return (
        <div className="space-y-compact" id="erp-year-accept">
            <p className="text-sm text-content-default">{t('erp.payrollYear.approve.warnings')}</p>
            {codes.map((code) => (
                <Acknowledge key={code} id={`erp-year-accept-${code}`} checked={accepted.includes(code)} onChange={(on) => onChange(on ? [...accepted, code] : accepted.filter((c) => c !== code))} label={t(`erp.payrollYear.${prefix}.${code}`)} />
            ))}
        </div>
    );
}

export function ApproveSettlementModal({ s, ...dialog }: YearStepProps & { s: YearSettlementView }) {
    const { t } = usePayrollWords();
    const send = useHrSend();
    const [accepted, setAccepted] = useState<readonly string[]>([]);
    return (
        <HrDialog
            {...dialog}
            id="erp-year-approve"
            title={t('erp.payrollYear.approve.title', { name: s.name ?? t('erp.hr.common.nameUnknown'), year: s.taxYear })}
            description={t('erp.payrollYear.approve.desc')}
            submitLabel={t('erp.payrollYear.approve.submit')}
            size="lg"
            blocked={!s.can.approve}
            version={s.version}
            send={(expectedVersion) => {
                if (s.warningCodes.some((c) => !accepted.includes(c))) return t('erp.payrollYear.approve.warningsMissing');
                return send(`${settlementPath(s.id)}/approve`, { expectedVersion, contentHash: s.contentHash, acceptedWarnings: s.warningCodes });
            }}
        >
            <SettlementBody s={s} />
            <AcceptWarnings codes={s.warningCodes} prefix="finding" accepted={accepted} onChange={setAccepted} />
        </HrDialog>
    );
}

export function DiscardYearModal({ what, path, version, blocked, ...dialog }: YearStepProps & { what: 'settlement' | 'statement'; path: string; version: number; blocked: boolean }) {
    const { t } = usePayrollWords();
    const send = useHrSend();
    const [code, setCode] = useState('');
    return (
        <HrDialog
            {...dialog}
            id="erp-year-discard"
            title={t(`erp.payrollYear.discard.title.${what}`)}
            description={t('erp.payrollYear.discard.desc')}
            submitLabel={t('erp.payrollYear.discard.submit')}
            destructive
            blocked={blocked}
            version={version}
            send={(expectedVersion) => (code ? send(`${path}/discard`, { expectedVersion, discardCode: code }) : t('erp.payroll.discard.codeMissing'))}
        >
            <ChoiceField id="erp-year-discard-code" label={t('erp.payroll.discard.codeLabel')} options={YEAR_DISCARD_CODES.map((value) => ({ value, label: t(`erp.payrollYear.discard.code.${value}`) }))} value={code} onChange={setCode} />
        </HrDialog>
    );
}

/** What was really withheld or given back by 31 January. Inflect moved nothing, so a person says it. */
export function DifferenceModal({ s, days, today, ...dialog }: YearStepProps & { s: YearSettlementView; days: YearOverview['days']; today: string }) {
    const { t, amount } = usePayrollWords();
    const send = useHrSend();
    const difference = s.figures.settled?.differenceMinor ?? 0;
    const again = s.warningCodes.includes('DIFFERENCE_ALREADY_SETTLED');
    const [became, setBecame] = useState<'' | 'ALL' | 'PART' | 'NONE'>('');
    const [way, setWay] = useState<'WITHHELD' | 'GIVEN_BACK'>(difference < 0 ? 'GIVEN_BACK' : 'WITHHELD');
    const [part, setPart] = useState('');
    const [movedOn, setMovedOn] = useState(today > days.settleBy || today < days.yearEnd ? '' : today);
    const [reference, setReference] = useState('');
    const options = (difference === 0 ? (['PART', 'NONE'] as const) : (['ALL', 'PART', 'NONE'] as const)).map((value) => ({ value, label: t(`erp.payrollYear.money.option.${value}`) }));
    return (
        <HrDialog
            {...dialog}
            id="erp-year-money"
            title={t('erp.payrollYear.money.title')}
            description={t(`erp.payrollYear.money.desc.${differenceKey(difference)}`, { amount: amount(Math.abs(difference)), day: formatDate(days.settleBy) })}
            submitLabel={t('erp.payrollYear.money.submit')}
            blocked={!s.can.recordDifference}
            version={s.version}
            send={(expectedVersion) => {
                if (!became) return t('erp.payrollYear.money.choose');
                const units = became === 'PART' ? decimalUnits(part, 2) : null;
                if (became === 'PART' && !units) return t('erp.payrollYear.form.problem.amountUnread');
                if (became !== 'NONE' && !movedOn) return t('erp.payrollYear.money.dayMissing');
                if (!reference.trim()) return t('erp.payrollYear.money.referenceMissing');
                const movedMinor = became === 'ALL' ? difference : became === 'PART' ? (way === 'WITHHELD' ? units! : -units!) : 0;
                return send(`${settlementPath(s.id)}/difference`, { expectedVersion, movedMinor, movedOn: became === 'NONE' ? null : movedOn, reference: reference.trim() });
            }}
        >
            {again && <p className="text-sm text-content-default">{t('erp.payrollYear.money.again')}</p>}
            <ChoiceField id="erp-year-money-became" label={t('erp.payrollYear.money.became')} options={options} value={became} onChange={(next) => setBecame(next as typeof became)} />
            {became === 'PART' && (
                <>
                    {/* The way is the difference's own, unless an earlier settlement moved money the other way. */}
                    {again && (
                        <ChoiceField id="erp-year-money-way" label={t('erp.payrollYear.money.way')} options={(['WITHHELD', 'GIVEN_BACK'] as const).map((value) => ({ value, label: t(`erp.payrollYear.money.wayOption.${value}`) }))} value={way} onChange={(next) => setWay(next as typeof way)} />
                    )}
                    <FormField label={t('erp.payrollYear.money.amount')} required>
                        <Input id="erp-year-money-amount" value={part} maxLength={12} inputMode="decimal" autoComplete="off" onChange={(e) => setPart(e.target.value)} />
                    </FormField>
                </>
            )}
            {(became === 'ALL' || became === 'PART') && <DayField id="erp-year-money-day" label={t('erp.payrollYear.money.day')} description={t('erp.payrollYear.money.dayHint', { from: formatDate(days.yearEnd), to: formatDate(days.settleBy) })} value={movedOn} onChange={setMovedOn} required />}
            <FormField label={t('erp.payrollYear.money.reference')} description={t('erp.payrollYear.money.referenceHint')} required>
                <Input id="erp-year-money-reference" value={reference} maxLength={200} autoComplete="off" onChange={(e) => setReference(e.target.value)} />
            </FormField>
        </HrDialog>
    );
}
