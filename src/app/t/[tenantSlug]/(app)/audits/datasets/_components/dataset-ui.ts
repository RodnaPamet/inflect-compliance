'use client';

/**
 * The words, figures and addresses the pages of client data share (Infleqt
 * Audit 6b). The server answers with codes; this is where they become sentences.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { DatasetUse } from '@/app-layer/usecases/audit-datasets';
import type { DatasetStatus } from '@/lib/audit-datasets/statuses';
import { isRunningDataset } from '@/lib/audit-datasets/statuses';
import { DATASET_MAX_ROWS, WORKSPACE_LINES_MAX } from '@/lib/audit-datasets/limits';
import { formatBytes } from '@/lib/format-bytes';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';

import { WHOLE_CHOICE } from '../../requests/_components/request-types';

export const DATASETS_ENDPOINT = '/audits/datasets';
export const datasetPath = (id: string) => `${DATASETS_ENDPOINT}/${encodeURIComponent(id)}`;
export const datasetsHref = (tenantSlug: string, auditId?: string) => `/t/${tenantSlug}/audits/datasets${auditId ? `?audit=${encodeURIComponent(auditId)}` : ''}`;
export const datasetHref = (tenantSlug: string, id: string) => `/t/${tenantSlug}/audits/datasets/${encodeURIComponent(id)}`;

/** The page that imports one file; `from` starts it from an earlier try. */
export function importHref(tenantSlug: string, itemId: string, from?: string): string {
    return `/t/${tenantSlug}/audits/datasets/new?item=${encodeURIComponent(itemId)}${from ? `&from=${encodeURIComponent(from)}` : ''}`;
}
export const chooseHref = (tenantSlug: string, auditId: string) => `/t/${tenantSlug}/audits/datasets/new?audit=${encodeURIComponent(auditId)}`;

/**
 * How often a page asks again: while one of these imports runs, and not after.
 * Hand SWR an inline arrow around it: SWR reads the interval when the page
 * opens, before there is data, and again only for another function.
 */
export const pollWhileRunning = (datasets: readonly { status: string }[]) => (datasets.some(({ status }) => isRunningDataset(status)) ? 3_000 : 0);

/** Slower while its summaries are made or will be tried again: that takes minutes, and nothing waits for it. */
export const pollWhileSummarised = (summary: { status: string; triedAgain: boolean } | null) => (summary?.status === 'PENDING' || summary?.triedAgain ? 15_000 : 0);

/** A picker shown whole, and named: the trigger is otherwise read out as the choice alone, without its question. */
export const wholeChoice = (label: string, chosen?: string | null) => ({
    ...WHOLE_CHOICE,
    buttonProps: { ...WHOLE_CHOICE.buttonProps, 'aria-label': chosen ? `${label}: ${chosen}` : label },
});

const VARIANT: Record<DatasetStatus, StatusBadgeVariant> = {
    QUEUED: 'neutral',
    CHECKING: 'info',
    LOADING: 'info',
    COMPLETE: 'success',
    REFUSED: 'error',
    FAILED: 'error',
    CANCELLED: 'neutral',
    DELETED: 'neutral',
};
export const statusVariant = (status: string): StatusBadgeVariant => (Object.hasOwn(VARIANT, status) ? VARIANT[status as DatasetStatus] : 'neutral');

/** Why a request to these routes was refused, as the server names it. */
export interface RefusedBecause {
    reason: string;
    line?: number | null;
    limit?: number | null;
    /** The request the file is on, for a file only the client can put right. */
    request?: { id: string; number: number };
    /** The work that is done with the data, which keeps it from being deleted. */
    uses?: DatasetUse[];
}

/** Whether the same question may be answered otherwise a moment later. What a file is does not change. */
export const mayPass = ({ reason }: RefusedBecause) => reason === '' || reason === 'PREVIEW_BUSY' || reason === 'REQUEST_NOT_ACCEPTED';

/** The named reason in a failed call, whether `apiPost` threw it or SWR kept it. */
export function refusedBecause(err: unknown): RefusedBecause | null {
    const details = (err as { details?: unknown } | null | undefined)?.details;
    const reason = typeof details === 'object' && details !== null ? (details as { reason?: unknown }).reason : undefined;
    return typeof reason === 'string' ? (details as RefusedBecause) : null;
}

/** An Excel file no spreadsheet program would write: one sentence says what to do about each. */
const DAMAGED = ['TABULAR_ARCHIVE_DAMAGED', 'TABULAR_ARCHIVE_UNSAFE_NAME', 'TABULAR_ARCHIVE_TOO_MANY_ENTRIES', 'TABULAR_ARCHIVE_BOMB', 'TABULAR_XML_NOT_ALLOWED', 'TABULAR_WORKBOOK_DAMAGED'];
/** Kept with the limit since 6c; one from before says none. */
const OVER_A_LIMIT = ['TABULAR_TOO_MANY_ROWS', 'TABULAR_FILE_TOO_LARGE'];
const ANSWERS = ['LABEL_NEEDED', 'FIELD_NOT_MAPPED', 'FIELD_NOT_OF_KIND', 'COLUMN_USED_TWICE', 'CURRENCY_NEEDED', 'CURRENCY_NOT_NEEDED', 'VAT_BASIS_NEEDED', 'VAT_BASIS_NOT_NEEDED', 'PERIOD_NEEDED', 'PERIOD_NOT_NEEDED', 'PERIOD_BACKWARDS', 'DAY_FORMAT_NEEDED', 'FLOW_NEEDED', 'FLOW_NOT_NEEDED', 'TYPES_TWICE', 'LINES_BACKWARDS'];

export function problemKey(code: string): string {
    return DAMAGED.includes(code) ? 'TABULAR_DAMAGED' : ANSWERS.includes(code) ? 'ANSWERS_INCOMPLETE' : code;
}

/** The product writes times in UTC. Here an hour says when to come back, so these pages keep to this person's own clock. */
const onThisClock = (value: string) => {
    const at = new Date(value);
    return new Date(at.getTime() - at.getTimezoneOffset() * 60_000);
};

export function useDatasetWords() {
    const t = useTranslations('auditDatasets');
    const locale = useLocale();
    return useMemo(() => {
        const number = (value: number) => new Intl.NumberFormat(locale).format(value);
        /** Decimal text, whole: a float would lose digits of a large one. */
        const decimal = (value: string, digits = 0) =>
            new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: 6 }).format(value as unknown as number);
        return {
            t,
            locale,
            number,
            decimal,
            money: (value: string, currency: string | null) => `${decimal(value, 2)}${currency ? ` ${currency}` : ''}`,
            day: (value: string) => formatDate(value),
            clock: (value: string) => onThisClock(value).toISOString().slice(11, 16),
            moment: (value: string) => formatDateTime(onThisClock(value)),
            kind: (kind: string) => (t.has(`kind.${kind}`) ? t(`kind.${kind}`) : kind),
            status: (status: string) => (t.has(`status.${status}`) ? t(`status.${status}`) : status),
            /** A field as its kind calls it: the amount of a sale is not a cost, and a purchase has a price paid. */
            field: (field: string, kind?: string | null) => {
                const own = kind === 'SALES_LINES' ? 'sales' : kind === 'PURCHASE_COSTS' ? 'purchase' : null;
                const ofKind = `${own}${field.charAt(0).toUpperCase()}${field.slice(1)}`;
                const key = own && t.has(`field.${ofKind}`) ? ofKind : field;
                return t.has(`field.${key}`) ? t(`field.${key}`) : field;
            },
            /** What stopped a file, a request or an import, in one sentence. */
            problem: (code: string | null, detail: { line?: number | null; limit?: number | null; held?: number | null; rows?: number; workbook?: boolean } = {}) => {
                const key = `problem.${problemKey(code ?? '')}${code === 'TABULAR_TOO_MANY_ROWS' && detail.workbook ? '_XLSX' : ''}`;
                if (code === null || !t.has(key)) return t('problemElsewhere');
                if (!detail.limit && OVER_A_LIMIT.includes(code)) return t('problem.OVER_A_LIMIT');
                const limit = code === 'WORKSPACE_FULL' ? number(WORKSPACE_LINES_MAX) : detail.limit ? (code === 'TABULAR_FILE_TOO_LARGE' ? formatBytes(detail.limit, locale) : number(detail.limit)) : '';
                return t(key, {
                    line: detail.line ? number(detail.line) : '',
                    limit,
                    held: number(detail.held ?? 0),
                    rows: number(detail.rows ?? 0),
                    csvRows: number(DATASET_MAX_ROWS.csv),
                });
            },
        };
    }, [t, locale]);
}
export type DatasetWords = ReturnType<typeof useDatasetWords>;
