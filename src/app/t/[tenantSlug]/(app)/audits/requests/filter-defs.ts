/**
 * Filters for the evidence-request list (#6039, Epic 53): audit, status,
 * "mine" and overdue, applied client-side to the rows the API returned.
 *
 * i18n: labels resolve at render through `buildRequestFilters(t, tGroup, audits)`
 * (`t = useTranslations('audits')`, `tGroup = useTranslations('common.filterGroups')`).
 * The audit options are the audits the rows belong to.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
import { CalendarClock, ClipboardList, ListChecks, UserRound } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const REQUEST_FILTER_KEYS = ['audit', 'status', 'mine', 'overdue'] as const;

const STATUS_KEYS = ['DRAFT', 'OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED', 'CANCELLED'] as const;

export function buildRequestFilters(t: T, tGroup: TGroup, audits: ReadonlyArray<{ id: string; title: string }>) {
    return createTypedFilterDefs()({
        audit: {
            label: t('evidenceRequests.filterAudit'),
            description: t('evidenceRequests.filterAuditDesc'),
            group: tGroup('attributes'),
            icon: ClipboardList,
            options: audits.map((a) => ({ value: a.id, label: a.title })),
            multiple: true,
            resetBehavior: 'clearable',
        },
        status: {
            label: t('evidenceRequests.filterStatus'),
            description: t('evidenceRequests.filterStatusDesc'),
            group: tGroup('attributes'),
            icon: ListChecks,
            options: optionsFromEnum(Object.fromEntries(STATUS_KEYS.map((s) => [s, t(`evidenceRequests.status.${s}`)]))),
            multiple: true,
            resetBehavior: 'clearable',
        },
        mine: {
            label: t('evidenceRequests.filterMine'),
            description: t('evidenceRequests.filterMineDesc'),
            group: tGroup('attributes'),
            icon: UserRound,
            options: optionsFromEnum({
                REQUESTEE: t('evidenceRequests.mine.REQUESTEE'),
                REQUESTER: t('evidenceRequests.mine.REQUESTER'),
            }),
            multiple: false,
            resetBehavior: 'clearable',
        },
        overdue: {
            label: t('evidenceRequests.filterOverdue'),
            description: t('evidenceRequests.filterOverdueDesc'),
            group: tGroup('attributes'),
            icon: CalendarClock,
            options: optionsFromEnum({ OVERDUE: t('evidenceRequests.overdueOption') }),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const).filters;
}
