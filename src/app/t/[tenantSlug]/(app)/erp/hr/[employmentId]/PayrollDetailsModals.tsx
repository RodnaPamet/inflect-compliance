'use client';

/** The forms behind a person's payroll details: how they are insured, an addition or deduction, and ending one (Inflect Business P23). */
import { useState } from 'react';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import type { PayTermsView } from '@/app-layer/usecases/erp/hr/payroll/pay-terms';
import { formatMonthYear } from '@inflect/ui/lib/format-date';
import { localDateOf } from '@/lib/tasks/deadline';
import { HR_TIME_ZONE, stepMonth } from '../_time/time-ui';
import { HrDialog } from '../HrDialog';
import { decimalUnits, PAY_COMPONENT_KIND_ORDER, PAYROLL_PATH, recentMonths, unitsAsText } from '../payroll/payroll-ui';
import { useCommandId, useHrSend, useHrT } from '../use-hr-ui';
import type { PayComponentRow } from './PayrollDetailsSection';

export interface DialogProps {
    onDone: () => void;
    onReread: () => void;
    onClose: () => void;
}

export const thisMonth = () => localDateOf(new Date(), HR_TIME_ZONE).slice(0, 7);

/** The next three months and the year before them, and the ones asked for. */
export function monthOptions(also: readonly (string | null)[] = []): { value: string; label: string }[] {
    const months = new Set([...recentMonths(stepMonth(thisMonth(), 3), 16), ...also.filter((m): m is string => m !== null)]);
    return [...months].sort((a, b) => (a < b ? 1 : -1)).map((value) => ({ value, label: formatMonthYear(`${value}-01`) }));
}

export function Choice({ id, label, description, options, value, onChange, required = true, placeholder }: { id: string; label: string; description?: string; options: { value: string; label: string }[]; value: string; onChange: (value: string) => void; required?: boolean; placeholder?: string }) {
    return (
        <FormField label={label} description={description} required={required}>
            <Combobox
                id={id}
                hideSearch
                matchTriggerWidth
                buttonProps={{ className: 'w-full' }}
                options={options}
                selected={options.find((o) => o.value === value) ?? null}
                setSelected={(option) => (option || !required) && onChange(option?.value ?? '')}
                placeholder={placeholder}
                caret
            />
        </FormField>
    );
}

export function RecordTermsModal({ view, onDone, onReread, onClose }: { view: PayTermsView } & DialogProps) {
    const t = useHrT();
    const send = useHrSend();
    // Newest first: a change starts from what is in force.
    const latest = view.terms.find((x) => x.termsNumber === view.latestNumber);
    const [from, setFrom] = useState(thisMonth());
    const [kind, setKind] = useState<string>(latest?.workerKind ?? 'STANDARD');
    const [category, setCategory] = useState<string>(latest?.labourCategory ?? 'III');
    const [cohort, setCohort] = useState<string>(latest?.pensionCohort ?? '');
    const [reference, setReference] = useState('');
    const named = (group: string, values: readonly string[]) => values.map((value) => ({ value, label: t(`erp.payroll.${group}.${value}`) }));
    return (
        <HrDialog
            id="erp-hr-pay-terms-form"
            title={t('erp.payroll.terms.formTitle')}
            description={t('erp.payroll.terms.formDesc')}
            submitLabel={t('erp.payroll.terms.submit')}
            version={view.latestNumber}
            send={(expectedNumber) => {
                if (!cohort) return t('erp.payroll.terms.cohortMissing');
                if (reference.trim().length < 3) return t('erp.payroll.common.referenceMissing');
                return send(`${PAYROLL_PATH}/employments/${view.employmentId}/terms`, { effectiveFrom: from, workerKind: kind, labourCategory: category, pensionCohort: cohort, sourceReference: reference.trim(), expectedNumber: expectedNumber ?? 0 });
            }}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
        >
            <Choice id="erp-hr-pay-terms-from" label={t('erp.payroll.component.fromField')} options={monthOptions()} value={from} onChange={setFrom} />
            <Choice id="erp-hr-pay-terms-kind" label={t('erp.payroll.source.workerKind')} options={named('workerKind', ['STANDARD', 'PENSIONER', 'SPECIALIST'])} value={kind} onChange={setKind} />
            {kind !== 'STANDARD' && <InlineNotice variant="warning">{t('erp.payroll.isolation.WORKER_KIND_UNSUPPORTED')}</InlineNotice>}
            <Choice id="erp-hr-pay-terms-category" label={t('erp.payroll.source.category')} options={named('category', ['III', 'II', 'I'])} value={category} onChange={setCategory} />
            <Choice id="erp-hr-pay-terms-cohort" label={t('erp.payroll.source.cohort')} options={named('cohort', ['BORN_FROM_1960', 'BORN_BEFORE_1960'])} value={cohort} onChange={setCohort} placeholder={t('erp.payroll.terms.cohortPlaceholder')} />
            <Reference id="erp-hr-pay-terms-reference" value={reference} onChange={setReference} />
        </HrDialog>
    );
}

export function AddComponentModal({ employmentId, onDone, onReread, onClose }: { employmentId: string } & DialogProps) {
    const t = useHrT();
    const send = useHrSend();
    const commandIdFor = useCommandId();
    const [kind, setKind] = useState('');
    const [label, setLabel] = useState('');
    const [amount, setAmount] = useState('');
    const [from, setFrom] = useState(thisMonth());
    const [to, setTo] = useState('');
    const [reference, setReference] = useState('');
    const months = monthOptions();
    return (
        <HrDialog
            id="erp-hr-pay-component-form"
            title={t('erp.payroll.component.formTitle')}
            description={t('erp.payroll.component.formDesc')}
            submitLabel={t('erp.payroll.component.submit')}
            version={null}
            send={() => {
                const cents = decimalUnits(amount, 2);
                if (!kind) return t('erp.payroll.component.kindMissing');
                if (!label.trim()) return t('erp.payroll.component.labelMissing');
                if (cents === null || cents <= 0) return t('erp.payroll.common.amountWrong');
                if (to && to < from) return t('erp.payroll.component.monthsWrong');
                if (reference.trim().length < 3) return t('erp.payroll.common.referenceMissing');
                const draft = { componentKind: kind, label: label.trim(), amount: unitsAsText(cents, 2), fromPeriod: from, toPeriod: to || null, sourceReference: reference.trim() };
                return send(`${PAYROLL_PATH}/employments/${employmentId}/components`, { ...draft, commandId: commandIdFor(draft) });
            }}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
        >
            <Choice
                id="erp-hr-pay-component-kind"
                label={t('erp.payroll.component.kindField')}
                description={kind ? t(`erp.payroll.componentHint.${kind}`) : undefined}
                options={PAY_COMPONENT_KIND_ORDER.map((value) => ({ value, label: t(`erp.payroll.componentKind.${value}`) }))}
                value={kind}
                onChange={setKind}
                placeholder={t('erp.payroll.component.kindPlaceholder')}
            />
            <FormField label={t('erp.payroll.component.labelField')} description={t('erp.payroll.component.labelHint')} required>
                <Input id="erp-hr-pay-component-label" value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />
            </FormField>
            <FormField label={t('erp.payroll.component.amountField')} required>
                <Input id="erp-hr-pay-component-amount" value={amount} inputMode="decimal" maxLength={16} onChange={(e) => setAmount(e.target.value)} />
            </FormField>
            <Choice id="erp-hr-pay-component-from" label={t('erp.payroll.component.fromField')} options={months} value={from} onChange={setFrom} />
            <Choice id="erp-hr-pay-component-to" label={t('erp.payroll.component.toField')} description={t('erp.payroll.component.toHint')} options={months} value={to} onChange={setTo} required={false} placeholder={t('erp.payroll.component.toPlaceholder')} />
            <Reference id="erp-hr-pay-component-reference" value={reference} onChange={setReference} />
        </HrDialog>
    );
}

export function EndComponentModal({ employmentId, component, onDone, onReread, onClose }: { employmentId: string; component: PayComponentRow } & DialogProps) {
    const t = useHrT();
    const send = useHrSend();
    const withdrawal = stepMonth(component.fromPeriod, -1);
    // A recorded last month can only come earlier.
    const latest = component.toPeriod !== null && component.toPeriod < thisMonth() ? component.toPeriod : thisMonth();
    const [to, setTo] = useState(latest < component.fromPeriod ? withdrawal : latest);
    const options = monthOptions([withdrawal, component.fromPeriod, component.toPeriod])
        .filter((o) => o.value >= withdrawal && (component.toPeriod === null || o.value <= component.toPeriod))
        .map((o) => (o.value === withdrawal ? { value: withdrawal, label: t('erp.payroll.component.neverApplied') } : o));
    return (
        <HrDialog
            id="erp-hr-pay-component-end"
            title={t('erp.payroll.component.endTitle', { label: component.label })}
            description={t('erp.payroll.component.endDesc')}
            submitLabel={t('erp.payroll.component.endSubmit')}
            blocked={!component.can.end}
            version={component.version}
            send={(expectedVersion) => send(`${PAYROLL_PATH}/components/${component.id}/end`, { employmentId, expectedVersion, toPeriod: to })}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
        >
            <Choice id="erp-hr-pay-component-last" label={t('erp.payroll.component.lastField')} options={options} value={to} onChange={setTo} />
        </HrDialog>
    );
}

export function Reference({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
    const t = useHrT();
    return (
        <FormField label={t('erp.payroll.common.reference')} description={t('erp.payroll.common.referenceHint')} required>
            <Input id={id} value={value} maxLength={500} onChange={(e) => onChange(e.target.value)} />
        </FormField>
    );
}
