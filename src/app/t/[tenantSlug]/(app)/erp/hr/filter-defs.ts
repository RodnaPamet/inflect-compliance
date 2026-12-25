/**
 * Filters for the employment register (Inflect Business P22.1/P22.2), read by
 * the server: the employments by status, the register deadlines by kind of
 * event, and both by how near the deadline is.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { CalendarClock, CircleDot, FileText } from 'lucide-react';
import type { EmploymentEventKind } from '@/lib/erp/hr/deadlines';
import type { DeadlineState, EmploymentStatus } from '@/lib/erp/hr/wire';
import { HR_LIST_PAGE_SIZE } from './hr-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const HR_VIEWS = ['employments', 'deadlines'] as const;
export type HrView = (typeof HR_VIEWS)[number];

const STATUSES = ['PREPARING', 'READY_TO_START', 'ACTIVE', 'ENDED', 'CANCELLED'] as const satisfies readonly EmploymentStatus[];
const KINDS = ['HIRE', 'AMENDMENT', 'TERMINATION'] as const satisfies readonly EmploymentEventKind[];
const DEADLINES = ['LATE', 'DUE_SOON'] as const satisfies readonly DeadlineState[];

function labels(t: T, prefix: string, keys: readonly string[]): Record<string, string> {
    return Object.fromEntries(keys.map((k) => [k, t(`${prefix}.${k}`)]));
}

function hrFilterDefsInput(t: T, tGroup: TGroup) {
    return {
        status: {
            label: t('erp.hr.filters.status'),
            description: t('erp.hr.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(labels(t, 'erp.hr.status', STATUSES)),
            multiple: false,
            resetBehavior: 'clearable',
        },
        kind: {
            label: t('erp.hr.filters.kind'),
            description: t('erp.hr.filters.kindDesc'),
            group: tGroup('attributes'),
            icon: FileText,
            options: optionsFromEnum(labels(t, 'erp.hr.eventKind', KINDS)),
            multiple: false,
            resetBehavior: 'clearable',
        },
        deadline: {
            label: t('erp.hr.filters.deadline'),
            description: t('erp.hr.filters.deadlineDesc'),
            group: tGroup('attributes'),
            icon: CalendarClock,
            options: optionsFromEnum(labels(t, 'erp.hr.deadlineState', DEADLINES)),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export const HR_FILTER_KEYS = ['status', 'kind', 'deadline'] as const;

/** The filters each view reads: a filter of the other view is not offered, and not sent. */
export const VIEW_FILTER_KEYS: Readonly<Record<HrView, readonly string[]>> = {
    employments: ['status', 'deadline'],
    deadlines: ['kind', 'deadline'],
};

export function buildHrFilters(t: T, tGroup: TGroup) {
    return createTypedFilterDefs()(hrFilterDefsInput(t, tGroup)).filters;
}

export function hrViewOf(raw: string | null | undefined): HrView {
    return raw === 'deadlines' ? 'deadlines' : 'employments';
}

/** The API caps a list query at this many characters. */
const QUERY_MAX = 200;

const oneOf = (values: readonly string[], raw: string | null | undefined) => (raw && values.includes(raw) ? raw : undefined);

export interface HrListQuery {
    readonly status?: string | null;
    readonly kind?: string | null;
    readonly deadline?: string | null;
    readonly q?: string | null;
}

/** The API path of a view's first page. A cursor is added after it. */
export function hrListPath(view: HrView, raw: HrListQuery): string {
    const params = new URLSearchParams();
    const deadline = oneOf(DEADLINES, raw.deadline);
    if (view === 'employments') {
        const status = oneOf(STATUSES, raw.status);
        const q = raw.q?.trim().slice(0, QUERY_MAX);
        if (status) params.set('status', status);
        if (q) params.set('q', q);
    } else {
        const kind = oneOf(KINDS, raw.kind);
        // A deadline stands only while its event is open.
        params.set('status', 'OPEN');
        if (kind) params.set('kind', kind);
    }
    if (deadline) params.set('deadline', deadline);
    params.set('limit', String(HR_LIST_PAGE_SIZE));
    return `/erp/hr/${view === 'employments' ? 'employments' : 'events'}?${params.toString()}`;
}
