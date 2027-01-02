/** Filters for the pay runs (Inflect Business P23), read by the server: where a run stands, and its month. */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { CalendarDays, CircleDot } from 'lucide-react';
import { formatMonthYear } from '@inflect/ui/lib/format-date';
import { PAY_RUN_STATUSES, recentMonths, type PayrollTranslate } from './payroll-ui';

export const PAYROLL_VIEWS = ['runs', 'year', 'rules', 'employer', 'accounts'] as const;
export type PayrollView = (typeof PAYROLL_VIEWS)[number];

export const payrollViewOf = (raw: string | null | undefined): PayrollView => PAYROLL_VIEWS.find((v) => v === raw) ?? 'runs';

export const PAY_RUN_FILTER_KEYS = ['status', 'period'] as const;

export function buildPayRunFilters(t: PayrollTranslate, tGroup: (key: string) => string, thisMonth: string) {
    return createTypedFilterDefs()({
        status: {
            label: t('erp.payroll.filters.status'),
            description: t('erp.payroll.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(PAY_RUN_STATUSES.map((s) => [s, t(`erp.payroll.status.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
        period: {
            label: t('erp.payroll.filters.period'),
            description: t('erp.payroll.filters.periodDesc'),
            group: tGroup('attributes'),
            icon: CalendarDays,
            options: optionsFromEnum(Object.fromEntries(recentMonths(thisMonth).map((m) => [m, formatMonthYear(`${m}-01`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    }).filters;
}
