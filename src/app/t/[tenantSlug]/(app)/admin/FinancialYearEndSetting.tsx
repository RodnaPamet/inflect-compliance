'use client';

import { useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { InfoTooltip } from '@/components/ui/tooltip';
import { useToast } from '@inflect/ui/components/ui/hooks/use-toast';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { apiErrorMessage } from '@/lib/api-error';
import {
    FINANCIAL_YEAR_END_MAX_DAY,
    financialYearEndOf,
    type FinancialYearEnd,
} from '@/lib/financial-year-end';

/**
 * FINANCIAL YEAR END (#6017, ISA 402) — the date the vendor report-coverage
 * check measures a SOC 1 report period against. It sits in the Admin hub's
 * header under the workspace language.
 *
 * A month and a day; "Not set" in the month clears it. A choice saves as soon
 * as both parts are chosen, through `PUT /admin/financial-year-end`, which
 * audits the change. A refusal puts the stored value back and says so. 29
 * February is not offered: the year end must exist every year, and the server
 * refuses it too.
 *
 * Rendered only for a holder of `admin.manage`, the key its PUT takes; the
 * server page reads the stored value and passes it in.
 */
export function FinancialYearEndSetting({ initial }: { initial: FinancialYearEnd | null }) {
    const t = useTranslations('financialYearEnd');
    const tui = useTranslations('common.ui');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();

    const stored = useRef<FinancialYearEnd | null>(initial);
    const [month, setMonth] = useState<number | null>(initial?.month ?? null);
    const [day, setDay] = useState<number | null>(initial?.day ?? null);
    const [busy, setBusy] = useState(false);

    const monthOptions: ComboboxOption[] = useMemo(() => {
        const fmt = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' });
        return [
            { value: '', label: t('notSet') },
            ...Array.from({ length: 12 }, (_, i) => ({
                value: String(i + 1),
                label: fmt.format(new Date(Date.UTC(2001, i, 1))),
            })),
        ];
    }, [locale, t]);

    const dayOptions: ComboboxOption[] = useMemo(() => {
        const max = month ? FINANCIAL_YEAR_END_MAX_DAY[month - 1] : 31;
        return Array.from({ length: max }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));
    }, [month]);

    async function save(nextMonth: number | null, nextDay: number | null) {
        const next = financialYearEndOf(nextMonth, nextDay);
        // Wait for both parts, unless the month was cleared.
        if (nextMonth !== null && next === null) return;
        const before = stored.current;
        if (before?.month === next?.month && before?.day === next?.day) return;
        setBusy(true);
        try {
            const res = await fetch(apiUrl('/admin/financial-year-end'), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ month: next?.month ?? null, day: next?.day ?? null }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                setMonth(before?.month ?? null);
                setDay(before?.day ?? null);
                toast.error(apiErrorMessage(body, t('saveFailed')));
                return;
            }
            const confirmed = (body as { financialYearEnd?: FinancialYearEnd | null }).financialYearEnd ?? null;
            stored.current = confirmed;
            setMonth(confirmed?.month ?? null);
            setDay(confirmed?.day ?? null);
            toast.success(t('saved'));
        } catch {
            setMonth(before?.month ?? null);
            setDay(before?.day ?? null);
            toast.error(t('saveFailed'));
        } finally {
            setBusy(false);
        }
    }

    function chooseMonth(value: string | undefined) {
        const nextMonth = value ? Number(value) : null;
        // A day past the new month's end is brought back to its last day.
        const nextDay = nextMonth === null ? null : day === null ? null : Math.min(day, FINANCIAL_YEAR_END_MAX_DAY[nextMonth - 1]);
        setMonth(nextMonth);
        setDay(nextDay);
        void save(nextMonth, nextDay);
    }

    function chooseDay(value: string | undefined) {
        const nextDay = value ? Number(value) : null;
        setDay(nextDay);
        void save(month, nextDay);
    }

    return (
        <div id="financial-year-end-setting" className="flex flex-col gap-tight" aria-busy={busy || undefined}>
            <div className="flex items-center gap-tight">
                <span className="text-sm text-content-muted">{t('title')}</span>
                <InfoTooltip
                    aria-label={tui('moreInfoAbout', { title: t('title') })}
                    iconClassName="h-3.5 w-3.5"
                    content={<p>{t('description')}</p>}
                />
            </div>
            <div className="flex flex-wrap items-center gap-tight self-end">
                <Combobox
                    id="financial-year-end-month"
                    hideSearch
                    selected={monthOptions.find((o) => o.value === (month ? String(month) : '')) ?? null}
                    setSelected={(opt) => chooseMonth(opt?.value)}
                    options={monthOptions}
                    placeholder={t('month')}
                    buttonProps={{ disabled: busy, 'aria-label': t('month') }}
                />
                {month !== null && (
                    <Combobox
                        id="financial-year-end-day"
                        hideSearch
                        selected={dayOptions.find((o) => o.value === (day ? String(day) : '')) ?? null}
                        setSelected={(opt) => chooseDay(opt?.value)}
                        options={dayOptions}
                        placeholder={t('day')}
                        buttonProps={{ disabled: busy, 'aria-label': t('day') }}
                    />
                )}
            </div>
        </div>
    );
}
