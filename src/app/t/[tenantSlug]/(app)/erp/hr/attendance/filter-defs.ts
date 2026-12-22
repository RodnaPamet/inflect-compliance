/**
 * The attendance lists' toolbar filters (Inflect Business P22.3). The API
 * applies every one. Absences have no filter by reason, because filtering by
 * a withheld reason would give it away.
 */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
import { CircleDot, Clock, UserRound } from 'lucide-react';
import { ABSENCE_STATUSES, SHIFT_KINDS, SHIFT_STATUSES } from '../_time/time-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;
export type PersonOption = { value: string; label: string };

export const SHIFT_FILTER_KEYS = ['person', 'kind', 'status'];
export const ABSENCE_FILTER_KEYS = ['person', 'status'];

function personFilter(t: T, tGroup: TGroup, people: PersonOption[]) {
    return {
        label: t('erp.hrTime.filters.person'),
        description: t('erp.hrTime.filters.personDesc'),
        group: tGroup('attributes'),
        icon: UserRound,
        options: people,
        multiple: false,
    };
}

export function buildShiftFilters(t: T, tGroup: TGroup, people: PersonOption[]) {
    return createTypedFilterDefs()({
        person: personFilter(t, tGroup, people),
        kind: {
            label: t('erp.hrTime.filters.shiftKind'),
            description: t('erp.hrTime.filters.shiftKindDesc'),
            group: tGroup('attributes'),
            icon: Clock,
            options: SHIFT_KINDS.map((value) => ({ value, label: t(`erp.hrTime.shiftKind.${value}`) })),
            multiple: false,
        },
        status: {
            label: t('erp.hrTime.filters.status'),
            description: t('erp.hrTime.filters.shiftStatusDesc'),
            group: tGroup('status'),
            icon: CircleDot,
            options: SHIFT_STATUSES.map((value) => ({ value, label: t(`erp.hrTime.shiftStatus.${value}`) })),
            multiple: false,
        },
    }).filters;
}

export function buildAbsenceFilters(t: T, tGroup: TGroup, people: PersonOption[]) {
    return createTypedFilterDefs()({
        person: personFilter(t, tGroup, people),
        status: {
            label: t('erp.hrTime.filters.status'),
            description: t('erp.hrTime.filters.absenceStatusDesc'),
            group: tGroup('status'),
            icon: CircleDot,
            options: ABSENCE_STATUSES.map((value) => ({ value, label: t(`erp.hrTime.absenceStatus.${value}`) })),
            multiple: false,
        },
    }).filters;
}
