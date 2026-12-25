/** Filters for the sickness and benefit documents (Inflect Business P24.2), read by the server. */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { Building2, CircleDot } from 'lucide-react';

export const BENEFIT_FILTER_KEYS = ['employer', 'open'] as const;

export interface EmployerChoice {
    readonly id: string;
    readonly code: string;
    readonly name: string;
}

export function buildBenefitFilters(t: (key: string, values?: Record<string, unknown>) => string, tGroup: (key: string) => string, employers: readonly EmployerChoice[]) {
    const { filters } = createTypedFilterDefs()({
        open: {
            label: t('erp.benefits.filters.open'),
            description: t('erp.benefits.filters.openDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum({ true: t('erp.benefits.filters.openOnly') }),
            multiple: false,
            resetBehavior: 'clearable',
        },
        employer: {
            label: t('erp.benefits.filters.employer'),
            description: t('erp.benefits.filters.employerDesc'),
            group: tGroup('attributes'),
            icon: Building2,
            options: optionsFromEnum(Object.fromEntries(employers.map((e) => [e.id, t('erp.benefits.employerOption', { code: e.code, name: e.name })]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    });
    return employers.length > 1 ? filters : filters.filter((f) => f.key !== 'employer');
}
