/**
 * What the CRM import screens share (Inflect Business P03.3c): the shapes the
 * pages hand their clients (dates as ISO strings, the same shapes the import
 * API returns as JSON), the badge tone of each status, the API paths, and
 * what a row's cells mean under the import's mapping.
 *
 * Pure, so a server page, a client island and a rendered test import the
 * same thing.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import {
    CRM_IMPORT_REJECT_CODES,
    importFieldsOf,
    type CrmImportField,
    type CrmImportKindValue,
    type CrmImportMapping,
} from '@/lib/crm/import-fields';

export type CrmImportStatusValue = 'STAGED' | 'READY' | 'COMMITTING' | 'PAUSED' | 'COMMITTED' | 'REVERSED';
export type CrmImportRowStatusValue = 'STAGED' | 'REJECTED' | 'READY' | 'NEEDS_REVIEW' | 'SKIPPED' | 'COMMITTED';

export const CRM_IMPORT_STATUSES: readonly CrmImportStatusValue[] = ['STAGED', 'READY', 'COMMITTING', 'PAUSED', 'COMMITTED', 'REVERSED'];
export const CRM_IMPORT_ROW_STATUSES: readonly CrmImportRowStatusValue[] = [
    'STAGED',
    'REJECTED',
    'READY',
    'NEEDS_REVIEW',
    'SKIPPED',
    'COMMITTED',
];

/** The bases a row's plan records, as the planner and a decision write them. */
export const CRM_IMPORT_MATCH_BASES = [
    'NEW',
    'ALIAS',
    'VERIFIED_IDENTIFIER',
    'UNVERIFIED_IDENTIFIER',
    'NAME_SIMILARITY',
    'CONTACT_AND_NAME',
    'SAME_CONTACT',
    'SAME_IN_FILE',
    'DECIDED',
    'SAME_AS_LINE',
] as const;

export const IMPORT_STATUS_VARIANT: Record<CrmImportStatusValue, StatusBadgeVariant> = {
    STAGED: 'neutral',
    READY: 'info',
    COMMITTING: 'warning',
    PAUSED: 'warning',
    COMMITTED: 'success',
    REVERSED: 'neutral',
};

export const IMPORT_ROW_STATUS_VARIANT: Record<CrmImportRowStatusValue, StatusBadgeVariant> = {
    STAGED: 'neutral',
    REJECTED: 'error',
    READY: 'info',
    NEEDS_REVIEW: 'warning',
    SKIPPED: 'neutral',
    COMMITTED: 'success',
};

export interface CrmImportListRow {
    id: string;
    kind: CrmImportKindValue;
    status: CrmImportStatusValue;
    sourceCode: string;
    rowCount: number;
    createdByUserId: string | null;
    createdAt: string;
    committedAt: string | null;
    reversedAt: string | null;
}

export interface CrmImportCountsView {
    byStatus: Record<CrmImportRowStatusValue, number>;
    toCreate: number;
    toMatch: number;
}

export interface CrmImportDetail {
    id: string;
    kind: CrmImportKindValue;
    status: CrmImportStatusValue;
    reversing: boolean;
    sourceCode: string;
    encoding: string;
    delimiter: string;
    headers: string[];
    mapping: CrmImportMapping | null;
    suggestedMapping: CrmImportMapping;
    defaultJurisdiction: string | null;
    rowCount: number;
    counts: CrmImportCountsView;
    version: number;
    createdByUserId: string | null;
    committedAt: string | null;
    pausedAt: string | null;
    reversedAt: string | null;
    createdAt: string;
}

export interface CrmImportRecordRefView {
    id: string;
    name: string;
}

export interface CrmImportRowItem {
    id: string;
    lineNumber: number;
    cells: string[];
    status: CrmImportRowStatusValue;
    plan: 'CREATE' | 'MATCH' | null;
    rejectReason: string | null;
    matchBasis: string | null;
    target: CrmImportRecordRefView | null;
    linkAccount: CrmImportRecordRefView | null;
    suggestions: CrmImportRecordRefView[];
    sameAsLine: number | null;
    decided: boolean;
}

export interface CrmImportKeptView {
    effect: string;
    record: { kind: 'ACCOUNT' | 'PERSON'; id: string; name: string } | null;
}

const iso = (d: Date | string | null | undefined): string | null =>
    d == null ? null : typeof d === 'string' ? d : d.toISOString();

export function importListRowOf(i: {
    id: string;
    kind: string;
    status: string;
    sourceCode: string;
    rowCount: number;
    createdByUserId: string | null;
    createdAt: Date | string;
    committedAt: Date | string | null;
    reversedAt: Date | string | null;
}): CrmImportListRow {
    return {
        id: i.id,
        kind: i.kind as CrmImportKindValue,
        status: i.status as CrmImportStatusValue,
        sourceCode: i.sourceCode,
        rowCount: i.rowCount,
        createdByUserId: i.createdByUserId,
        createdAt: iso(i.createdAt) as string,
        committedAt: iso(i.committedAt),
        reversedAt: iso(i.reversedAt),
    };
}

export function importDetailOf(v: {
    id: string;
    kind: string;
    status: string;
    reversing: boolean;
    sourceCode: string;
    encoding: string;
    delimiter: string;
    headers: string[];
    mapping: CrmImportMapping | null;
    suggestedMapping: CrmImportMapping;
    defaultJurisdiction: string | null;
    rowCount: number;
    counts: { byStatus: Record<string, number>; toCreate: number; toMatch: number };
    version: number;
    createdByUserId: string | null;
    committedAt: Date | string | null;
    pausedAt: Date | string | null;
    reversedAt: Date | string | null;
    createdAt: Date | string;
}): CrmImportDetail {
    const byStatus = Object.fromEntries(CRM_IMPORT_ROW_STATUSES.map((s) => [s, v.counts.byStatus[s] ?? 0])) as Record<
        CrmImportRowStatusValue,
        number
    >;
    return {
        id: v.id,
        kind: v.kind as CrmImportKindValue,
        status: v.status as CrmImportStatusValue,
        reversing: v.reversing,
        sourceCode: v.sourceCode,
        encoding: v.encoding,
        delimiter: v.delimiter,
        headers: v.headers,
        mapping: v.mapping,
        suggestedMapping: v.suggestedMapping,
        defaultJurisdiction: v.defaultJurisdiction,
        rowCount: v.rowCount,
        counts: { byStatus, toCreate: v.counts.toCreate, toMatch: v.counts.toMatch },
        version: v.version,
        createdByUserId: v.createdByUserId,
        committedAt: iso(v.committedAt),
        pausedAt: iso(v.pausedAt),
        reversedAt: iso(v.reversedAt),
        createdAt: iso(v.createdAt) as string,
    };
}

export const IMPORT_PAGE_SIZE = 25;
export const IMPORT_ROWS_PAGE_SIZE = 50;

/** The import list's API path, as the server page and the browser read it. */
export function importListPath(cursor?: string): string {
    const params = new URLSearchParams({ limit: String(IMPORT_PAGE_SIZE) });
    if (cursor) params.set('cursor', cursor);
    return `/crm/imports?${params.toString()}`;
}

/** An import's rows, optionally of one status, as the server page and the browser read them. */
export function importRowsPath(importId: string, status: CrmImportRowStatusValue | null, cursor?: string | number): string {
    const params = new URLSearchParams({ limit: String(IMPORT_ROWS_PAGE_SIZE) });
    if (status) params.set('status', status);
    if (cursor !== undefined && cursor !== null) params.set('cursor', String(cursor));
    return `/crm/imports/${importId}/rows?${params.toString()}`;
}

/** A row's cell for a field under the mapping, trimmed; null when unmapped or blank. */
export function cellOf(cells: readonly string[], mapping: CrmImportMapping | null, field: CrmImportField): string | null {
    const column = mapping?.[field];
    if (column === undefined || column === null) return null;
    const value = cells[column]?.trim();
    return value ? value : null;
}

/** What names a row on screen: its name cell, else null for the caller to word. */
export function rowNameOf(kind: CrmImportKindValue, cells: readonly string[], mapping: CrmImportMapping | null): string | null {
    return cellOf(cells, mapping, kind === 'ACCOUNTS' ? 'name' : 'fullName');
}

/** The second line under a row's name: a person's address or number, an account's company number. */
export function rowDetailOf(kind: CrmImportKindValue, cells: readonly string[], mapping: CrmImportMapping | null): string | null {
    if (kind === 'PEOPLE') return cellOf(cells, mapping, 'email') ?? cellOf(cells, mapping, 'phone');
    return cellOf(cells, mapping, 'companyNumber') ?? cellOf(cells, mapping, 'vatNumber');
}

/** The mapping a person starts from: the saved one, else the one suggested from the headers. */
export function startingMapping(detail: Pick<CrmImportDetail, 'kind' | 'mapping' | 'suggestedMapping'>): CrmImportMapping {
    const from = detail.mapping ?? detail.suggestedMapping;
    const fields = importFieldsOf(detail.kind);
    return Object.fromEntries(Object.entries(from).filter(([f]) => (fields as readonly string[]).includes(f))) as CrmImportMapping;
}

/**
 * Where an import stands, for the screen to offer the next act:
 *
 *   MAP        staged, or planned and not yet committed: the columns can change
 *   COMMIT     committing has begun; carry on, or pause
 *   PAUSED     paused by a person; resume to carry on
 *   REVERSING  a reversal has begun and not finished; carry it on
 *   DONE       committed
 *   REVERSED   reversed
 */
export type CrmImportStep = 'MAP' | 'COMMIT' | 'PAUSED' | 'REVERSING' | 'DONE' | 'REVERSED';

export function importStepOf(d: Pick<CrmImportDetail, 'status' | 'reversing'>): CrmImportStep {
    if (d.status === 'REVERSED') return 'REVERSED';
    if (d.reversing) return 'REVERSING';
    if (d.status === 'COMMITTED') return 'DONE';
    if (d.status === 'PAUSED') return 'PAUSED';
    if (d.status === 'COMMITTING') return 'COMMIT';
    return 'MAP';
}

/** Whether a row's identity decision may be made or changed now. */
export function mayDecideRow(d: Pick<CrmImportDetail, 'status' | 'reversing'>, row: Pick<CrmImportRowItem, 'status' | 'decided'>): boolean {
    if (d.reversing || !['READY', 'COMMITTING', 'PAUSED'].includes(d.status)) return false;
    return row.status === 'NEEDS_REVIEW' || (row.decided && (row.status === 'READY' || row.status === 'SKIPPED'));
}

/**
 * What happens to a row, as a message key under `crm.imports.rows` and its
 * values: a rejected row says why (its code, never prose), a committed one
 * names the record it became when the caller can see it, a ready one says
 * whether it creates, adds to a record or joins an earlier row.
 */
export function rowOutcomeOf(
    row: Pick<CrmImportRowItem, 'status' | 'plan' | 'rejectReason' | 'target' | 'sameAsLine'>,
): { key: string; values?: Record<string, string | number> } {
    switch (row.status) {
        case 'REJECTED':
            return row.rejectReason && (CRM_IMPORT_REJECT_CODES as readonly string[]).includes(row.rejectReason)
                ? { key: `reject.${row.rejectReason}` }
                : { key: 'outcome.skipped' };
        case 'STAGED':
            return { key: 'outcome.staged' };
        case 'NEEDS_REVIEW':
            return { key: 'outcome.review' };
        case 'SKIPPED':
            return { key: 'outcome.skipped' };
        case 'COMMITTED':
            return row.target ? { key: 'outcome.committedTo', values: { name: row.target.name } } : { key: 'outcome.committed' };
        case 'READY':
            if (row.sameAsLine !== null) return { key: 'outcome.sameAs', values: { line: row.sameAsLine } };
            if (row.plan === 'MATCH') {
                return row.target ? { key: 'outcome.match', values: { name: row.target.name } } : { key: 'outcome.matchHidden' };
            }
            return { key: 'outcome.create' };
    }
}

/** Bases a decision window explains; any other basis shows no reason. */
export const EXPLAINED_MATCH_BASES = ['NAME_SIMILARITY', 'UNVERIFIED_IDENTIFIER', 'SAME_CONTACT', 'SAME_IN_FILE', 'CONTACT_AND_NAME'] as const;

/** A source code suggested from a file's name: lower-case, `-` for anything else, at most 40. */
export function sourceCodeFromFileName(fileName: string): string {
    const base = fileName.replace(/\.[^.]*$/, '').toLowerCase();
    const slug = base
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^[-_]+|[-_]+$/g, '')
        .slice(0, 40)
        .replace(/[-_]+$/g, '');
    return slug;
}

/** A fresh import key: the idempotency key of one staging, kept across a retry of it. */
export function newImportKey(): string {
    return `crm-import-${globalThis.crypto.randomUUID()}`;
}
