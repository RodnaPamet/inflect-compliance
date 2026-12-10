'use client';

/**
 * The client's financial year end on the new-client form (Infleqt Audit 1a):
 * a month picker, then a day picker bounded by that month.
 *
 * Its own module so the form can load it with `next/dynamic`: only an audit
 * firm's form shows it, and the Combobox it is built on would otherwise sit
 * in the First Load JS of every organization's new-workspace page.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FINANCIAL_YEAR_END_MAX_DAY } from '@/lib/financial-year-end';

interface Props {
    month: number | null;
    day: number | null;
    onChange: (next: { month: number | null; day: number | null }) => void;
}

export default function YearEndPicker({ month, day, onChange }: Props) {
    const tYearEnd = useTranslations('financialYearEnd');
    const locale = useLocale();
    const monthOptions: ComboboxOption[] = useMemo(() => {
        const fmt = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' });
        return [
            { value: '', label: tYearEnd('notSet') },
            ...Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: fmt.format(new Date(Date.UTC(2001, i, 1))) })),
        ];
    }, [locale, tYearEnd]);
    const dayOptions: ComboboxOption[] = useMemo(() => {
        const max = month ? FINANCIAL_YEAR_END_MAX_DAY[month - 1] : 31;
        return Array.from({ length: max }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));
    }, [month]);

    return (
        <>
            <Combobox
                id="org-new-client-year-end-month"
                hideSearch
                selected={monthOptions.find((o) => o.value === (month ? String(month) : '')) ?? null}
                setSelected={(opt) => {
                    const nextMonth = opt?.value ? Number(opt.value) : null;
                    onChange({
                        month: nextMonth,
                        day: nextMonth === null || day === null ? null : Math.min(day, FINANCIAL_YEAR_END_MAX_DAY[nextMonth - 1]),
                    });
                }}
                options={monthOptions}
                placeholder={tYearEnd('month')}
                buttonProps={{ 'aria-label': tYearEnd('month') }}
            />
            {month !== null && (
                <Combobox
                    id="org-new-client-year-end-day"
                    hideSearch
                    selected={dayOptions.find((o) => o.value === (day ? String(day) : '')) ?? null}
                    setSelected={(opt) => onChange({ month, day: opt?.value ? Number(opt.value) : null })}
                    options={dayOptions}
                    placeholder={tYearEnd('day')}
                    buttonProps={{ 'aria-label': tYearEnd('day') }}
                />
            )}
        </>
    );
}
