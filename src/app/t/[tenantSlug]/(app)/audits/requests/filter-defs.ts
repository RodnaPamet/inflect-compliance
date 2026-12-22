/**
 * Filters for the evidence-request list (#6039, Epic 53): audit, status and
 * overdue, applied client-side to the rows the API returned. Whose requests
 * are shown is the list's "My requests" / "Team requests" switch, not a
 * filter (Infleqt Audit 4Ua, decision 103).
 *
 * i18n: labels resolve at render through `buildRequestFilters(t, tGroup, audits)`
 * (`t = useTranslations('audits')`, `tGroup = useTranslations('common.filterGroups')`).
 * The audit options are the audits the rows belong to.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
import { REQUEST_FILTER_KEYS } from '@/lib/audit-evidence-requests/list-filter';
import { CalendarClock, ClipboardList, ListChecks, Star, Tag, Tags, UserCheck } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

/** The filter keys, shared with the Excel export (4Un). */
export { REQUEST_FILTER_KEYS };

/**
 * The filters both products offer. Tags and primary people are the audit
 * edition's (decision 168): elsewhere nothing on the list could name or clear
 * such a filter, so one in the address is not read rather than narrowing it.
 */
export const SHARED_REQUEST_FILTER_KEYS = REQUEST_FILTER_KEYS.filter(
    (k) => k !== 'tag' && k !== 'owner' && k !== 'requestee',
);

/** The primary owners and primary requestees the rows carry (4Ui), by name. */
export interface PrimaryPeopleFilter {
    owners: ReadonlyArray<{ id: string; name: string }>;
    requestees: ReadonlyArray<{ id: string; name: string }>;
}

/** One of the firm's named request fields (4Ug): its slot, name and the values the rows hold. */
export interface FirmFieldFilter {
    slot: 1 | 2 | 3;
    name: string;
    values: ReadonlyArray<{ id: string; label: string }>;
}

const STATUS_KEYS = ['DRAFT', 'OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED', 'CANCELLED'] as const;

export function buildRequestFilters(
    t: T,
    tGroup: TGroup,
    audits: ReadonlyArray<{ id: string; title: string }>,
    firmFields: readonly FirmFieldFilter[] = [],
    tags: ReadonlyArray<{ key: string; label: string }> = [],
    primaries: PrimaryPeopleFilter = { owners: [], requestees: [] },
) {
    // Each side's primary (4Ui, decision 132), from the people the rows carry.
    const person = (key: 'owner' | 'requestee', people: PrimaryPeopleFilter['owners']) =>
        people.length === 0
            ? {}
            : {
                  [key]: {
                      label: t(`evidenceRequests.primary.${key}Filter`),
                      description: t(`evidenceRequests.primary.${key}FilterDesc`),
                      group: tGroup('people'),
                      icon: key === 'owner' ? Star : UserCheck,
                      options: people.map((p) => ({ value: p.id, label: p.name })),
                      multiple: true,
                      resetBehavior: 'clearable' as const,
                  },
              };
    // The firm's named fields (4Ug) filter by the values the rows hold; the
    // name is the firm's own words, so it is not translated.
    const field = (slot: 1 | 2 | 3) => {
        const f = firmFields.find((x) => x.slot === slot);
        if (!f || f.values.length === 0) return {};
        return {
            [`field${slot}`]: {
                label: f.name,
                description: t('evidenceRequests.firmFields.filterDesc', { name: f.name }),
                group: tGroup('attributes'),
                icon: Tag,
                options: f.values.map((v) => ({ value: v.id, label: v.label })),
                multiple: true,
                resetBehavior: 'clearable' as const,
            },
        };
    };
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
        overdue: {
            label: t('evidenceRequests.filterOverdue'),
            description: t('evidenceRequests.filterOverdueDesc'),
            group: tGroup('attributes'),
            icon: CalendarClock,
            options: optionsFromEnum({ OVERDUE: t('evidenceRequests.overdueOption') }),
            multiple: false,
            resetBehavior: 'clearable',
        },
        ...field(1),
        ...field(2),
        ...field(3),
        // The firm's tags (4Uh), as the rows carry them; any one of those picked.
        ...(tags.length > 0
            ? {
                  tag: {
                      label: t('evidenceRequests.tags.filter'),
                      description: t('evidenceRequests.tags.filterDesc'),
                      group: tGroup('attributes'),
                      icon: Tags,
                      options: tags.map((x) => ({ value: x.key, label: x.label })),
                      multiple: true,
                      resetBehavior: 'clearable' as const,
                  },
              }
            : {}),
        ...person('owner', primaries.owners),
        ...person('requestee', primaries.requestees),
    } as const).filters;
}
