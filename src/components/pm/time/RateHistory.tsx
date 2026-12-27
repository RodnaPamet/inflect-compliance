'use client';

/**
 * One scope's billable rates (Islestone module A20c; Islestone's
 * `components/time/RateHistory.tsx`, sub-phase 3.4d, same licensor; its owner
 * decisions 272 and 273): newest first, each in force from its date until the
 * next, "No rate" for a row that says none from its date. A row whose date has
 * not come is removed through the undo toast; a rate set for a date replaces
 * that date's row. Mounted only for a person the server lets see rates.
 */
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { formatMinorAmount, parseMoney } from '@/lib/pm/time/money';
import type { BillableRateData } from '@/lib/pm/time/totals';
import { formatDate } from '@inflect/ui/lib/format-date';

import { useTimesheetWrites, type RateScope } from './use-timesheets';

/** The scope's rows, newest first. */
export function ratesOf(rates: readonly BillableRateData[], scope: RateScope): BillableRateData[] {
    return rates
        .filter((r) => r.level === scope.level && (scope.level !== 'PROJECT' || r.projectId === scope.projectId) && (scope.level !== 'MEMBER' || r.userId === scope.userId))
        .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
}

/** The row in force on `today` among one scope's, newest first. */
export const rateOn = (rates: readonly BillableRateData[], today: string): BillableRateData | undefined => rates.find((r) => r.effectiveFrom <= today);

export function RateHistory({ idPrefix, scope, rates, currency, today, label }: { idPrefix: string; scope: RateScope; rates: readonly BillableRateData[]; currency: string | null; today: string; label: string }) {
    const t = useTranslations('modules.pm.time.rates');
    const locale = useLocale();
    const writes = useTimesheetWrites();
    const rows = ratesOf(rates, scope);
    const [date, setDate] = useState<string | null>(today);
    const [amount, setAmount] = useState('');
    const [none, setNone] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (!currency) return setError(t('currencyFirst'));
        if (!date) return setError(t('pickDate'));
        const minor = none ? null : parseMoney(amount, currency);
        if (!none && minor === null) return setError(t('invalidAmount'));
        setSaving(true);
        const refused = await writes.setRate(scope, { effectiveFrom: date, hourlyRateMinor: minor });
        setSaving(false);
        setError(refused);
        if (refused) return;
        setAmount('');
        setNone(false);
    };

    return (
        <div className="space-y-tight" data-testid={`${idPrefix}-rates`}>
            {rows.length === 0 ? (
                <p className="text-sm text-content-muted">{t('none')}</p>
            ) : (
                <ul className="divide-y divide-border-subtle" aria-label={t('historyOf', { of: label })}>
                    {rows.map((r) => (
                        <li key={r.id} className="flex flex-wrap items-center justify-between gap-tight py-1 text-sm">
                            <span>
                                {t('fromDate', {
                                    date: formatDate(r.effectiveFrom),
                                    rate: r.hourlyRateMinor === null || !currency ? t('noRate') : t('perHour', { amount: formatMinorAmount(r.hourlyRateMinor, currency, locale) }),
                                })}
                            </span>
                            {r.removable && <Button variant="ghost" size="sm" text={t('remove')} aria-label={t('removeFrom', { date: formatDate(r.effectiveFrom) })} onClick={() => writes.removeRate(scope, r)} />}
                        </li>
                    ))}
                </ul>
            )}
            <form onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-default" aria-label={t('setFor', { of: label })}>
                <FormField label={t('from')}>
                    <DatePicker id={`${idPrefix}-rate-date`} value={parseYMD(date)} onChange={(d) => setDate(toYMD(d))} />
                </FormField>
                <FormField label={currency ? t('hourlyRateIn', { currency }) : t('hourlyRate')}>
                    <Input id={`${idPrefix}-rate-amount`} value={amount} onChange={(e) => setAmount(e.target.value)} disabled={none} inputMode="decimal" autoComplete="off" />
                </FormField>
                <label className="flex items-center gap-tight pb-2 text-sm" htmlFor={`${idPrefix}-rate-none`}>
                    <Checkbox id={`${idPrefix}-rate-none`} checked={none} onCheckedChange={(c) => setNone(c === true)} />
                    {t('noRateFrom')}
                </label>
                <Button id={`${idPrefix}-rate-save`} type="submit" variant="secondary" size="sm" text={t('set')} loading={saving} disabled={!currency} />
            </form>
            {!currency && <p className="text-xs text-content-muted">{t('currencyFirst')}</p>}
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {error}
                </p>
            )}
        </div>
    );
}
