/** Filters for the declarations (Inflect Business P24), read by the server: which declaration, and its month. */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { CalendarDays, FileText } from 'lucide-react';
import { DECLARATION_KINDS } from '@/lib/erp/declarations/contract';
import { formatMonthYear } from '@inflect/ui/lib/format-date';
import { recentMonths, type PayrollTranslate } from '../payroll/payroll-ui';

export const DECLARATION_FILTER_KEYS = ['kind', 'month'] as const;

export function buildDeclarationFilters(t: PayrollTranslate, tGroup: (key: string) => string, thisMonth: string) {
    return createTypedFilterDefs()({
        kind: {
            label: t('erp.declarations.filters.kind'),
            description: t('erp.declarations.filters.kindDesc'),
            group: tGroup('attributes'),
            icon: FileText,
            options: optionsFromEnum(Object.fromEntries(DECLARATION_KINDS.map((k) => [k, t(`erp.declarations.kind.${k}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
        month: {
            label: t('erp.declarations.filters.month'),
            description: t('erp.declarations.filters.monthDesc'),
            group: tGroup('attributes'),
            icon: CalendarDays,
            options: optionsFromEnum(Object.fromEntries(recentMonths(thisMonth).map((m) => [m, formatMonthYear(`${m}-01`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    }).filters;
}
