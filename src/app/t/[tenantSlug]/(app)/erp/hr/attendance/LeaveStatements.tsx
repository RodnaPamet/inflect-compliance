'use client';

/**
 * What only a person can say about somebody's leave (Inflect Business P32.3):
 * the service before this job, which years the days brought forward are from,
 * and leave that was postponed. They move the day leave lapses and never the
 * balance's entries. Each is written once; a change is the next record.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Heading } from '@/components/ui/typography';
import type { LeaveStatementInput, LeaveStatements } from '@/lib/erp/hr/labour-wire';
import { LEAVE_POSTPONED_FOR, type LeavePostponedFor } from '@/lib/erp/hr/leave-years';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { HrDialog } from '../HrDialog';
import { hrTimePath } from '../_time/time-ui';
import { useHrTimeT } from '../_time/use-hr-time';
import { useHrSend } from '../use-hr-ui';

type Statement = LeaveStatementInput['statement'];
/** A statement without its number, which the dialog holds. */
type Draft = LeaveStatementInput extends infer T ? (T extends LeaveStatementInput ? Omit<T, 'expectedNo'> : never) : never;

const wholeNumber = (text: string): number | null => (/^\d{1,4}$/.test(text.trim()) ? Number(text.trim()) : null);

export function LeaveStatementsSection({ employmentId, openingRecorded, onChanged }: { employmentId: string; openingRecorded: boolean; onChanged: () => void }) {
    const t = useHrTimeT();
    const { data, mutate } = useTenantSWR<LeaveStatements>(hrTimePath.leaveStatements(employmentId));
    const [open, setOpen] = useState<{ statement: Statement; year?: number } | null>(null);
    if (!data) return null;
    const { service, openingYears, postponed } = data;
    const shared = {
        employmentId,
        statements: data,
        onReread: () => void mutate(),
        onDone: () => {
            void mutate();
            onChanged();
            setOpen(null);
        },
        onClose: () => setOpen(null),
    };
    const item = (statement: Statement, text: string, recorded: boolean, year?: number) => (
        <li key={`${statement}-${year ?? ''}`} className="flex flex-wrap items-start justify-between gap-compact py-compact text-sm">
            <span className="min-w-0 break-words">{text}</span>
            {data.canRecord && (
                <Button variant="ghost" size="sm" onClick={() => setOpen({ statement, year })} id={`hr-leave-state-${statement}${year ? `-${year}` : ''}`}>
                    {t(recorded ? 'erp.labourLimits.leave.change' : 'erp.labourLimits.leave.record')}
                </Button>
            )}
        </li>
    );
    return (
        <div className="space-y-compact" data-testid="hr-leave-statements">
            <Heading level={3}>{t('erp.labourLimits.leave.stated')}</Heading>
            <ul className="divide-y divide-border-subtle">
                {item(
                    'SERVICE_BEFORE',
                    service.months === null
                        ? t('erp.labourLimits.leave.serviceNone')
                        : `${service.months === 0 ? t('erp.labourLimits.leave.serviceFirst') : t('erp.labourLimits.leave.service', { months: service.months })} ${service.evidence ?? ''}`.trim(),
                    service.recordNo > 0,
                )}
                {openingRecorded &&
                    item(
                        'OPENING_YEARS',
                        openingYears.years === null
                            ? t('erp.labourLimits.leave.openingNone')
                            : `${t('erp.labourLimits.leave.opening', { years: openingYears.years.map((y) => t('erp.labourLimits.leave.openingYear', { year: String(y.year), days: y.days })).join(', ') })} ${openingYears.evidence ?? ''}`.trim(),
                        openingYears.recordNo > 0,
                    )}
                {postponed.map((p) =>
                    item(
                        'LEAVE_POSTPONED',
                        [
                            t('erp.labourLimits.leave.postponed', { year: String(p.year), days: p.days }),
                            t(`erp.labourLimits.leave.for.${p.postponedFor}`),
                            p.reasonEndedIn === null ? t('erp.labourLimits.leave.reasonStands') : t('erp.labourLimits.leave.reasonEnded', { year: String(p.reasonEndedIn) }),
                        ].join(' '),
                        true,
                        p.year,
                    ),
                )}
            </ul>
            {data.canRecord && (
                <Button variant="secondary" size="sm" onClick={() => setOpen({ statement: 'LEAVE_POSTPONED' })} id="hr-leave-state-LEAVE_POSTPONED">
                    {t('erp.labourLimits.leave.postpone')}
                </Button>
            )}
            {open?.statement === 'SERVICE_BEFORE' && <ServiceModal {...shared} />}
            {open?.statement === 'OPENING_YEARS' && <OpeningYearsModal {...shared} />}
            {open?.statement === 'LEAVE_POSTPONED' && <PostponedModal {...shared} year={open.year ?? null} />}
        </div>
    );
}

interface ModalProps {
    employmentId: string;
    statements: LeaveStatements;
    onReread: () => void;
    onDone: () => void;
    onClose: () => void;
}

/** The frame the three share: one statement, or the sentence saying what is missing. */
function StatementModal({ employmentId, statement, recordNo, draft, onReread, onDone, onClose, children }: Omit<ModalProps, 'statements'> & {
    statement: Statement;
    recordNo: number;
    draft: () => Draft | string;
    children: React.ReactNode;
}) {
    const t = useHrTimeT();
    const send = useHrSend();
    return (
        <HrDialog
            id="hr-leave-statement"
            title={t(`erp.labourLimits.leave.title.${statement}`)}
            description={t(`erp.labourLimits.leave.description.${statement}`)}
            submitLabel={t('erp.labourLimits.leave.submit')}
            version={recordNo}
            send={(expectedNo) => {
                const asked = draft();
                return typeof asked === 'string' ? asked : send(hrTimePath.leaveStatements(employmentId), { ...asked, expectedNo });
            }}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
        >
            {children}
        </HrDialog>
    );
}

function TextField({ id, label, hint, value, onChange, numeric = false, max = 4, required = true }: {
    id: string;
    label: string;
    hint?: string;
    value: string;
    onChange: (value: string) => void;
    numeric?: boolean;
    max?: number;
    required?: boolean;
}) {
    return (
        <FormField label={label} required={required} description={hint}>
            <Input id={id} value={value} inputMode={numeric ? 'numeric' : undefined} maxLength={max} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
        </FormField>
    );
}

function ServiceModal({ statements: { service }, ...rest }: ModalProps) {
    const t = useHrTimeT();
    const [months, setMonths] = useState(service.months === null ? '' : String(service.months));
    const [evidence, setEvidence] = useState(service.evidence ?? '');
    return (
        <StatementModal
            {...rest}
            statement="SERVICE_BEFORE"
            recordNo={service.recordNo}
            draft={() => {
                const whole = wholeNumber(months);
                if (whole === null) return t('erp.labourLimits.leave.monthsMissing');
                if (evidence.trim() === '') return t('erp.labourLimits.leave.evidenceMissing');
                return { statement: 'SERVICE_BEFORE', months: whole, evidence: evidence.trim() };
            }}
        >
            <TextField id="hr-leave-service-months" label={t('erp.labourLimits.leave.field.months')} hint={t('erp.labourLimits.leave.monthsHint')} value={months} onChange={setMonths} numeric />
            <TextField id="hr-leave-evidence" label={t('erp.labourLimits.leave.field.evidence')} hint={t('erp.labourLimits.leave.evidenceHint')} value={evidence} onChange={setEvidence} max={500} />
        </StatementModal>
    );
}

function OpeningYearsModal({ statements: { openingYears }, ...rest }: ModalProps) {
    const t = useHrTimeT();
    const [rows, setRows] = useState(() => (openingYears.years ?? [{ year: null, days: null }]).map((y) => ({ year: String(y.year ?? ''), days: String(y.days ?? '') })));
    const [evidence, setEvidence] = useState(openingYears.evidence ?? '');
    const set = (at: number, change: Partial<{ year: string; days: string }>) => setRows(rows.map((r, i) => (i === at ? { ...r, ...change } : r)));
    return (
        <StatementModal
            {...rest}
            statement="OPENING_YEARS"
            recordNo={openingYears.recordNo}
            draft={() => {
                const years = rows.filter((r) => r.year.trim() !== '' || r.days.trim() !== '').map((r) => ({ year: wholeNumber(r.year), days: wholeNumber(r.days) }));
                const whole = years.flatMap((y) => (y.year !== null && y.year >= 2000 && y.days !== null ? [{ year: y.year, days: y.days }] : []));
                if (years.length === 0 || whole.length !== years.length) return t('erp.labourLimits.leave.yearsWrong');
                if (evidence.trim() === '') return t('erp.labourLimits.leave.evidenceMissing');
                return { statement: 'OPENING_YEARS', years: whole, evidence: evidence.trim() };
            }}
        >
            {rows.map((r, at) => (
                <div key={at} className="grid grid-cols-2 gap-default">
                    <TextField id={`hr-leave-opening-year-${at}`} label={t('erp.labourLimits.leave.field.year')} value={r.year} onChange={(year) => set(at, { year })} numeric />
                    <TextField id={`hr-leave-opening-days-${at}`} label={t('erp.labourLimits.leave.field.days')} value={r.days} onChange={(days) => set(at, { days })} numeric max={3} />
                </div>
            ))}
            <Button variant="ghost" size="sm" onClick={() => setRows([...rows, { year: '', days: '' }])} id="hr-leave-opening-more">
                {t('erp.labourLimits.leave.anotherYear')}
            </Button>
            <TextField id="hr-leave-evidence" label={t('erp.labourLimits.leave.field.evidence')} hint={t('erp.labourLimits.leave.evidenceHint')} value={evidence} onChange={setEvidence} max={500} />
        </StatementModal>
    );
}

function PostponedModal({ statements: { postponed }, year: known, ...rest }: ModalProps & { year: number | null }) {
    const t = useHrTimeT();
    const of = (year: number | null) => postponed.find((p) => p.year === year);
    const [year, setYear] = useState(known === null ? '' : String(known));
    const [days, setDays] = useState(String(of(known)?.days ?? ''));
    const [endedIn, setEndedIn] = useState(String(of(known)?.reasonEndedIn ?? ''));
    const [reason, setReason] = useState<LeavePostponedFor | null>(of(known)?.postponedFor ?? null);
    const reasons = LEAVE_POSTPONED_FOR.map((value) => ({ value, label: t(`erp.labourLimits.leave.for.${value}`) }));
    return (
        <StatementModal
            {...rest}
            statement="LEAVE_POSTPONED"
            // A year stated before is changed, never stated twice.
            recordNo={of(wholeNumber(year))?.recordNo ?? 0}
            draft={() => {
                const y = wholeNumber(year);
                const d = wholeNumber(days);
                const ended = endedIn.trim() === '' ? null : wholeNumber(endedIn);
                if (y === null || y < 2000 || d === null || (endedIn.trim() !== '' && ended === null)) return t('erp.labourLimits.leave.yearsWrong');
                if (reason === null) return t('erp.hrTime.need.cause');
                return { statement: 'LEAVE_POSTPONED', year: y, days: d, reasonEndedIn: ended, postponedFor: reason };
            }}
        >
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <TextField id="hr-leave-postponed-year" label={t('erp.labourLimits.leave.field.year')} value={year} onChange={setYear} numeric />
                <TextField id="hr-leave-postponed-days" label={t('erp.labourLimits.leave.field.postponedDays')} hint={t('erp.labourLimits.leave.postponedDaysHint')} value={days} onChange={setDays} numeric max={3} />
            </div>
            <FormField label={t('erp.labourLimits.leave.field.postponedFor')} required>
                <Combobox
                    id="hr-leave-postponed-for"
                    hideSearch
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    options={reasons}
                    selected={reasons.find((r) => r.value === reason) ?? null}
                    setSelected={(option) => setReason((option?.value as LeavePostponedFor | undefined) ?? null)}
                    caret
                />
            </FormField>
            <TextField id="hr-leave-postponed-ended" label={t('erp.labourLimits.leave.field.reasonEndedIn')} hint={t('erp.labourLimits.leave.reasonEndedHint')} value={endedIn} onChange={setEndedIn} numeric required={false} />
        </StatementModal>
    );
}
