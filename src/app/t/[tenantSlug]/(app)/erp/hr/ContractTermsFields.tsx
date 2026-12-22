'use client';

/** The terms of one contract version, as a form (Inflect Business P22.1). */
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ContractBasis } from '@/lib/erp/hr/wire';
import type { ContractDraft } from './contract-draft';
import { DayField } from './DayField';
import { WEEK_DAYS } from './hr-ui';
import { useHrT } from './use-hr-ui';

const BASES = ['INDEFINITE', 'FIXED_TERM', 'PROBATION'] as const satisfies readonly ContractBasis[];

export function ContractTermsFields({
    draft,
    onChange,
    pay,
    idPrefix,
}: {
    draft: ContractDraft;
    onChange: (next: ContractDraft) => void;
    /** `hidden` for somebody who may not read pay: the field is not there at all. */
    pay: 'required' | 'optional' | 'hidden';
    idPrefix: string;
}) {
    const t = useHrT();
    const set = <K extends keyof ContractDraft>(key: K, value: ContractDraft[K]) => onChange({ ...draft, [key]: value });
    const basisOptions: ComboboxOption[] = BASES.map((b) => ({ value: b, label: t(`erp.hr.basis.${b}`) }));

    return (
        <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
            <DayField id={`${idPrefix}-signed`} label={t('erp.hr.field.signedOn')} value={draft.signedOn} onChange={(d) => set('signedOn', d)} required />
            <DayField
                id={`${idPrefix}-effective`}
                label={t('erp.hr.field.effectiveFrom')}
                value={draft.effectiveFrom}
                onChange={(d) => set('effectiveFrom', d)}
                required
            />
            <FormField label={t('erp.hr.field.positionTitle')} required>
                <Input id={`${idPrefix}-position`} value={draft.positionTitle} onChange={(e) => set('positionTitle', e.target.value)} maxLength={200} />
            </FormField>
            <FormField label={t('erp.hr.field.occupationCode')} description={t('erp.hr.field.occupationCodeHint')} required>
                <Input
                    id={`${idPrefix}-occupation`}
                    value={draft.occupationCode}
                    onChange={(e) => set('occupationCode', e.target.value)}
                    inputMode="numeric"
                    maxLength={8}
                />
            </FormField>
            <FormField label={t('erp.hr.field.contractBasis')} required>
                <Combobox
                    hideSearch
                    id={`${idPrefix}-basis`}
                    options={basisOptions}
                    selected={basisOptions.find((o) => o.value === draft.contractBasis) ?? null}
                    setSelected={(o) => o && set('contractBasis', o.value as ContractBasis)}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    caret
                />
            </FormField>
            {draft.contractBasis === 'FIXED_TERM' && (
                <DayField id={`${idPrefix}-term`} label={t('erp.hr.field.termEndsOn')} value={draft.termEndsOn} onChange={(d) => set('termEndsOn', d)} required />
            )}
            <div role="group" aria-labelledby={`${idPrefix}-days`} className="space-y-tight sm:col-span-2">
                <p id={`${idPrefix}-days`} className="text-sm font-medium text-content-default">
                    {t('erp.hr.field.workDays')}
                </p>
                <div className="flex flex-wrap gap-default">
                    {WEEK_DAYS.map((day) => (
                        <span key={day} className="inline-flex items-center gap-tight">
                            <Checkbox
                                id={`${idPrefix}-day-${day}`}
                                checked={draft.workDays.includes(day)}
                                onCheckedChange={(on) => set('workDays', on === true ? [...draft.workDays, day] : draft.workDays.filter((d) => d !== day))}
                            />
                            <Label htmlFor={`${idPrefix}-day-${day}`}>
                                {t(`erp.hr.weekDay.day${day}`)}
                            </Label>
                        </span>
                    ))}
                </div>
            </div>
            <FormField label={t('erp.hr.field.dailyHours')} required>
                <Input id={`${idPrefix}-hours`} value={draft.dailyHours} onChange={(e) => set('dailyHours', e.target.value)} inputMode="decimal" maxLength={5} />
            </FormField>
            <FormField label={t('erp.hr.field.startTime')} required>
                <Input id={`${idPrefix}-start`} type="time" value={draft.startTime} onChange={(e) => set('startTime', e.target.value)} />
            </FormField>
            <FormField label={t('erp.hr.field.breakMinutes')} required>
                <Input id={`${idPrefix}-break`} value={draft.breakMinutes} onChange={(e) => set('breakMinutes', e.target.value)} inputMode="numeric" maxLength={3} />
            </FormField>
            <FormField label={t('erp.hr.field.annualLeaveDays')} required>
                <Input id={`${idPrefix}-leave`} value={draft.annualLeaveDays} onChange={(e) => set('annualLeaveDays', e.target.value)} inputMode="numeric" maxLength={3} />
            </FormField>
            {pay !== 'hidden' && (
                <FormField
                    label={t('erp.hr.field.baseSalary', { currency: draft.salaryCurrency })}
                    description={pay === 'optional' ? t('erp.hr.field.baseSalaryKeepHint') : undefined}
                    required={pay === 'required'}
                >
                    <Input
                        id={`${idPrefix}-salary`}
                        value={draft.baseSalary}
                        onChange={(e) => set('baseSalary', e.target.value)}
                        inputMode="decimal"
                        maxLength={16}
                        autoComplete="off"
                    />
                </FormField>
            )}
        </div>
    );
}
