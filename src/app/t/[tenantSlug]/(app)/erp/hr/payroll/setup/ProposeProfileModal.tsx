'use client';

/**
 * Propose the employer's figures from a month onwards (Inflect Business P23.1).
 * It starts from the latest set, so a change of one figure is one change; the
 * server checks every figure against the rules of that month.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { publishedFloorsFor } from '@/lib/erp/payroll/insurance-floors';
import { accidentRateOf, rulesetForPeriod } from '@/lib/erp/payroll/rulesets';
import type { EmployerProfileView } from '@/app-layer/usecases/erp/hr/payroll/profiles';
import { formatMonthYear } from '@inflect/ui/lib/format-date';
import { stepMonth } from '../../_time/time-ui';
import { HrDialog } from '../../HrDialog';
import { useLocale } from 'next-intl';
import { useCommandId, useHrSend, useHrT } from '../../use-hr-ui';
import { decimalUnits, nightRateText, payAmountText, PAYROLL_PATH, rateText, recentMonths, unitsAsText } from '../payroll-ui';

const GROUPS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

interface Draft {
    activityCode: string;
    workAccident: string;
    overtime: string;
    holiday: string;
    /** Cents an hour. */
    night: string;
    reference: string;
    floors: Record<string, string>;
}

const draftOf = (p: EmployerProfileView | null): Draft => ({
    activityCode: p?.economicActivityCode ?? '',
    workAccident: p ? unitsAsText(p.workAccidentBp, 2) : '',
    overtime: p ? unitsAsText(p.overtimeBp, 2) : '50',
    holiday: p ? unitsAsText(p.holidayBp, 2) : '100',
    night: p ? unitsAsText(p.nightPerHourMilli, 3) : '',
    reference: '',
    floors: { ...(p?.occupationFloors ?? {}) },
});

export function ProposeProfileModal({ bookId, today, latest, onClose, onReread }: { bookId: string; today: string; latest: EmployerProfileView | null; onClose: () => void; onReread: () => void }) {
    const t = useHrT();
    const locale = useLocale();
    const send = useHrSend();
    const commandIdFor = useCommandId();
    const [draft, setDraft] = useState(() => draftOf(latest));
    const [from, setFrom] = useState(today.slice(0, 7));
    const months = recentMonths(stepMonth(today.slice(0, 7), 1), 13).map((m) => ({ value: m, label: formatMonthYear(`${m}-01`) }));
    // What the law gives for the month and the activity, where the rules list it.
    const rules = rulesetForPeriod(from);
    const ofActivity = rules && draft.activityCode.trim() !== '' ? accidentRateOf(draft.activityCode, rules) : null;
    // No group is insured on less than the minimum wage, which the published amount was under early in 2026.
    const published = publishedFloorsFor(draft.activityCode, from);
    const floorsOfLaw = Object.entries(published?.byGroup ?? {}).map(([group, { leastMinor, mostMinor }]) => {
        const least = Math.max(leastMinor, rules?.minimumWageMinor ?? 0);
        return [group, { least, most: Math.max(mostMinor, least) }] as const;
    });
    const money = (minor: number) => payAmountText(minor, locale);
    const floorHint = (group: string) => {
        const law = floorsOfLaw.find(([of]) => of === group)?.[1];
        if (!law) return undefined;
        return law.least === law.most
            ? t('erp.payroll.profile.published.amount', { amount: money(law.least) })
            : t('erp.payroll.profile.published.between', { least: money(law.least), most: money(law.most) });
    };
    const fillFromLaw = () =>
        setDraft({ ...draft, floors: { ...draft.floors, ...Object.fromEntries(floorsOfLaw.filter(([, law]) => law.least === law.most).map(([group, law]) => [group, unitsAsText(law.least, 2)])) } });
    const lawful: Partial<Record<keyof Draft, string>> = {
        ...(rules?.accidentBpByDivision ? { activityCode: t(ofActivity === 'NO_SUCH_ACTIVITY' ? 'erp.payroll.profile.problem.ACTIVITY_CODE_NOT_KID_2025' : 'erp.payroll.profile.hint.activityCode2025') } : {}),
        ...(typeof ofActivity === 'number' ? { workAccident: t('erp.payroll.profile.hint.workAccidentIs', { rate: rateText(ofActivity, locale) }) } : {}),
        ...(rules ? { night: t('erp.payroll.profile.hint.nightAtLeast', { rate: nightRateText(rules.minimumNightPerHourMilli, locale) }) } : {}),
    };
    const set = (key: Exclude<keyof Draft, 'floors'>) => (e: React.ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, [key]: e.target.value });
    const text = (key: Exclude<keyof Draft, 'floors'>, over: { hint?: boolean; numeric?: boolean; max?: number } = {}) => (
        <FormField label={t(`erp.payroll.profile.field.${key}`)} required description={over.hint ? (lawful[key] ?? t(`erp.payroll.profile.hint.${key}`)) : undefined}>
            <Input id={`erp-payroll-profile-${key}`} value={draft[key]} inputMode={over.numeric ? 'decimal' : undefined} maxLength={over.max ?? 20} onChange={set(key)} />
        </FormField>
    );

    function body(): string | Record<string, unknown> {
        const workAccidentBp = decimalUnits(draft.workAccident, 2);
        const overtimeBp = decimalUnits(draft.overtime, 2);
        const holidayBp = decimalUnits(draft.holiday, 2);
        const nightPerHourMilli = decimalUnits(draft.night, 3);
        if (!draft.activityCode.trim()) return t('erp.payroll.profile.problem.ACTIVITY_CODE_MISSING');
        if (workAccidentBp === null || overtimeBp === null || holidayBp === null || nightPerHourMilli === null) return t('erp.payroll.profile.numberWrong');
        const floors = Object.entries(draft.floors).filter(([, amount]) => amount.trim() !== '');
        if (floors.length === 0) return t('erp.payroll.profile.problem.FLOORS_MISSING');
        if (floors.some(([, amount]) => decimalUnits(amount, 2) === null)) return t('erp.payroll.common.amountWrong');
        if (draft.reference.trim().length < 3) return t('erp.payroll.common.referenceMissing');
        return {
            bookId,
            effectiveFrom: from,
            economicActivityCode: draft.activityCode.trim(),
            workAccidentBp,
            occupationFloors: Object.fromEntries(floors.map(([group, amount]) => [group, unitsAsText(decimalUnits(amount, 2) ?? 0, 2)])),
            overtimeBp,
            holidayBp,
            nightPerHourMilli,
            sourceReference: draft.reference.trim(),
        };
    }

    return (
        <HrDialog
            id="erp-payroll-profile"
            title={t('erp.payroll.profile.title')}
            description={t('erp.payroll.profile.desc')}
            submitLabel={t('erp.payroll.profile.submit')}
            size="lg"
            version={null}
            send={() => {
                const asked = body();
                return typeof asked === 'string' ? asked : send(`${PAYROLL_PATH}/profiles`, { ...asked, commandId: commandIdFor(asked) });
            }}
            onDone={() => {
                onReread();
                onClose();
            }}
            onReread={onReread}
            onClose={onClose}
            refusalExtra={(details) =>
                Array.isArray(details?.problems) ? (
                    <ul className="list-disc pl-5" id="erp-payroll-profile-problems">
                        {details.problems.map((code) => (
                            <li key={String(code)}>{t(`erp.payroll.profile.problem.${String(code)}`)}</li>
                        ))}
                    </ul>
                ) : null
            }
        >
            <FormField label={t('erp.payroll.component.fromField')} required>
                <Combobox
                    id="erp-payroll-profile-from"
                    hideSearch
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    options={months}
                    selected={months.find((m) => m.value === from) ?? null}
                    setSelected={(option) => option && setFrom(option.value)}
                    caret
                />
            </FormField>
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                {text('activityCode', { hint: true })}
                {text('workAccident', { hint: true, numeric: true })}
                {text('overtime', { hint: true, numeric: true })}
                {text('holiday', { numeric: true })}
                {text('night', { hint: true, numeric: true })}
            </div>
            <div className="space-y-tight" role="group" aria-labelledby="erp-payroll-profile-floors">
                <p className="text-sm font-medium text-content-default" id="erp-payroll-profile-floors">
                    {t('erp.payroll.profile.floors')}
                </p>
                <p className="text-xs text-content-muted">{t('erp.payroll.profile.floorsHint')}</p>
                {published ? (
                    <div className="flex flex-wrap items-center justify-between gap-compact">
                        <p className="min-w-0 basis-60 grow text-xs text-content-muted" id="erp-payroll-profile-published">
                            {t('erp.payroll.profile.published.rows', { rows: published.rows.join(', ') })}
                        </p>
                        <Button variant="secondary" size="sm" onClick={fillFromLaw} id="erp-payroll-profile-use-published">
                            {t('erp.payroll.profile.published.use')}
                        </Button>
                    </div>
                ) : (
                    draft.activityCode.trim() !== '' && (
                        <p className="text-xs text-content-muted" id="erp-payroll-profile-published">
                            {t('erp.payroll.profile.published.none')}
                        </p>
                    )
                )}
                <div className="grid grid-cols-2 gap-compact sm:grid-cols-3">
                    {GROUPS.map((group) => (
                        <FormField key={group} label={t('erp.payroll.profile.group', { group })} description={floorHint(group)}>
                            <Input
                                id={`erp-payroll-profile-floor-${group}`}
                                value={draft.floors[group] ?? ''}
                                inputMode="decimal"
                                maxLength={12}
                                onChange={(e) => setDraft({ ...draft, floors: { ...draft.floors, [group]: e.target.value } })}
                            />
                        </FormField>
                    ))}
                </div>
            </div>
            {text('reference', { hint: true, max: 500 })}
        </HrDialog>
    );
}
