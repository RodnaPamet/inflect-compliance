/**
 * The evidence-request lists' narrowing, in ONE pure module (Infleqt Audit
 * 4Un, #6457; owner decisions 156-159).
 *
 * Both lists (the auditor's and a client user's) read every request the
 * caller may see and narrow it in the browser: the filters, the search text,
 * "My requests" / "Team requests" and "Show accepted". The Excel export holds
 * exactly the requests the list shows (decision 157), so the server narrows
 * with these same functions, from the same state, sent as the export's query
 * (`listExportQuery` / `parseListExportQuery`). A second copy of the rules on
 * the server would drift from the screen; there is none.
 *
 * Past the read cap (4UH) both ask the database for the audits and statuses
 * chosen first (`listNarrowing`), then narrow what comes back as above.
 *
 * Client-safe: no server import.
 */
import { EVIDENCE_REQUEST_STATUSES } from './rules';

// ─── Grouping and the finished switch ───────────────────────────────

export interface GroupableRequest {
    id: string;
    auditId: string;
    auditTitle: string;
    number: number;
    status: string;
}

export interface RequestGroup<T> {
    auditId: string;
    auditTitle: string;
    rows: T[];
}

/**
 * Rows grouped by audit: groups by audit title (then id, so two audits of one
 * name keep a stable order), requests within a group by number, as the
 * request list of an audit is read.
 */
export function groupRequestsByAudit<T extends GroupableRequest>(rows: readonly T[]): RequestGroup<T>[] {
    const byAudit = new Map<string, RequestGroup<T>>();
    for (const row of rows) {
        let group = byAudit.get(row.auditId);
        if (!group) {
            group = { auditId: row.auditId, auditTitle: row.auditTitle, rows: [] };
            byAudit.set(row.auditId, group);
        }
        group.rows.push(row);
    }
    const groups = [...byAudit.values()];
    for (const g of groups) g.rows.sort((a, b) => a.number - b.number);
    return groups.sort((a, b) => a.auditTitle.localeCompare(b.auditTitle) || a.auditId.localeCompare(b.auditId));
}

/** The rows in the order the grouped list reads them, group after group. */
export function inListOrder<T extends GroupableRequest>(rows: readonly T[]): T[] {
    return groupRequestsByAudit(rows).flatMap((g) => g.rows);
}

/**
 * The rows "Show accepted" leaves: with it off, a finished request is left out
 * unless the status filter names its status.
 */
export function withoutFinished<T extends { status: string }>(
    rows: readonly T[],
    showFinished: boolean,
    finished: readonly string[],
    statusFilter: readonly string[],
): T[] {
    if (showFinished) return [...rows];
    return rows.filter((r) => !finished.includes(r.status) || statusFilter.includes(r.status));
}

export type RequestListView = 'MINE' | 'TEAM';

// ─── The auditor's list ─────────────────────────────────────────────

export const REQUEST_FILTER_KEYS = [
    'audit',
    'status',
    'overdue',
    'field1',
    'field2',
    'field3',
    'tag',
    'owner',
    'requestee',
] as const;

export type RequestFilterState = Partial<Record<(typeof REQUEST_FILTER_KEYS)[number], string[]>>;

/** Finished on the auditor's list: out of it until "Show accepted and cancelled" is on. */
export const FINISHED_STATUSES = ['ACCEPTED', 'CANCELLED'] as const;

interface PersonOnRequest {
    id: string;
    primary?: boolean;
}

/** What the auditor's filters read of a row. */
export interface FilterableRequest {
    auditId: string;
    auditTitle: string;
    label: string;
    title: string;
    description: string | null;
    status: string;
    overdue: boolean;
    requesters: readonly PersonOnRequest[];
    requestees: readonly PersonOnRequest[];
    firmFields?: ReadonlyArray<{ slot: number; value: { id: string } | null }>;
    tags?: ReadonlyArray<{ key: string }>;
}

/** A side's primary (4Ui): the one marked, else the first. */
export function primaryOf<P extends PersonOnRequest>(people: readonly P[]): P | undefined {
    return people.find((p) => p.primary) ?? people[0];
}

function matchesSearch(r: { label: string; title: string; auditTitle: string; description: string | null }, needle: string): boolean {
    return !needle || `${r.label} ${r.title} ${r.auditTitle} ${r.description ?? ''}`.toLowerCase().includes(needle);
}

/**
 * Narrow rows by the filter state, the search text, whose requests are shown
 * ("My requests": the viewer asks or is asked) and the finished switch.
 */
export function filterRequests<T extends FilterableRequest>(
    rows: readonly T[],
    state: RequestFilterState,
    search: string,
    me: string,
    options: { view: RequestListView; showFinished: boolean } = { view: 'TEAM', showFinished: true },
): T[] {
    const audits = state.audit ?? [];
    const statuses = state.status ?? [];
    const overdue = (state.overdue ?? []).length > 0;
    const fieldPicks = ([1, 2, 3] as const).map((slot) => ({ slot, ids: state[`field${slot}`] ?? [] }));
    const tagPicks = state.tag ?? [];
    const ownerPicks = state.owner ?? [];
    const requesteePicks = state.requestee ?? [];
    const needle = search.trim().toLowerCase();
    const matched = rows.filter(
        (r) =>
            (audits.length === 0 || audits.includes(r.auditId)) &&
            (statuses.length === 0 || statuses.includes(r.status)) &&
            (options.view !== 'MINE' ||
                r.requesters.some((p) => p.id === me) ||
                r.requestees.some((p) => p.id === me)) &&
            (!overdue || r.overdue) &&
            fieldPicks.every(
                (f) => f.ids.length === 0 || f.ids.includes(r.firmFields?.find((x) => x.slot === f.slot)?.value?.id ?? ''),
            ) &&
            (tagPicks.length === 0 || (r.tags ?? []).some((x) => tagPicks.includes(x.key))) &&
            (ownerPicks.length === 0 || ownerPicks.includes(primaryOf(r.requesters)?.id ?? '')) &&
            (requesteePicks.length === 0 || requesteePicks.includes(primaryOf(r.requestees)?.id ?? '')) &&
            matchesSearch(r, needle),
    );
    return withoutFinished(matched, options.showFinished, FINISHED_STATUSES, statuses);
}

// ─── A client user's list ───────────────────────────────────────────

export const CLIENT_REQUEST_FILTER_KEYS = ['status', 'audit', 'overdue'] as const;

export type ClientRequestFilterState = Partial<Record<(typeof CLIENT_REQUEST_FILTER_KEYS)[number], string[]>>;

/** What a Client counts as finished: out of the list until "Show accepted" is on. */
export const CLIENT_FINISHED_STATUSES = ['ACCEPTED'] as const;

/** What a client's filters read of a row. */
export interface FilterableClientRequest {
    auditId: string;
    auditTitle: string;
    label: string;
    title: string;
    description: string | null;
    status: string;
    overdue: boolean;
    askedOfMe: boolean;
}

/**
 * Narrow rows by the filter state, the search text, whose requests are shown
 * and "Show accepted".
 */
export function filterClientRequests<T extends FilterableClientRequest>(
    rows: readonly T[],
    state: ClientRequestFilterState,
    search: string,
    options: { view: RequestListView; showFinished: boolean } = { view: 'TEAM', showFinished: true },
): T[] {
    const statuses = state.status ?? [];
    const audits = state.audit ?? [];
    const overdue = (state.overdue ?? []).length > 0;
    const needle = search.trim().toLowerCase();
    const matched = rows.filter(
        (r) =>
            (statuses.length === 0 || statuses.includes(r.status)) &&
            (audits.length === 0 || audits.includes(r.auditId)) &&
            (options.view !== 'MINE' || r.askedOfMe) &&
            (!overdue || r.overdue) &&
            matchesSearch(r, needle),
    );
    return withoutFinished(matched, options.showFinished, CLIENT_FINISHED_STATUSES, statuses);
}

// ─── What the database narrows ──────────────────────────────────────

/** The part of a list's state the database can apply before the read's cap. */
export interface ListNarrowing {
    auditIds?: string[];
    statuses?: string[];
}

/**
 * The audits and statuses a list's state names, for a read that would
 * otherwise stop at its cap (4UH). It never decides what the list shows: the
 * rows it leaves still go through `filterRequests` / `filterClientRequests`,
 * so it only keeps rows those would drop anyway from using up the cap.
 */
export function listNarrowing(
    state: { audit?: string[]; status?: string[] },
    showFinished: boolean,
    finished: readonly string[],
): ListNarrowing {
    const audits = state.audit ?? [];
    const statuses = state.status ?? [];
    return {
        ...(audits.length > 0 ? { auditIds: audits } : {}),
        ...(statuses.length > 0
            ? { statuses }
            : showFinished
              ? {}
              : { statuses: EVIDENCE_REQUEST_STATUSES.filter((s) => !finished.includes(s)) }),
    };
}

/** `listNarrowing` as the list routes take it: comma-separated `auditIds` and `statuses`. */
export function listNarrowingQuery(n: ListNarrowing): string {
    const params = new URLSearchParams();
    if (n.auditIds) params.set('auditIds', n.auditIds.join(','));
    if (n.statuses) params.set('statuses', n.statuses.join(','));
    return params.toString();
}

// ─── The export's query ─────────────────────────────────────────────

/** What the list shows, as the export is asked for it. */
export interface ListExportState<K extends string> {
    state: Partial<Record<K, string[]>>;
    search: string;
    view: RequestListView;
    showFinished: boolean;
}

/** At most this many values per filter key, and this much search text. */
export const EXPORT_QUERY_MAX_VALUES = 200;
export const EXPORT_QUERY_MAX_SEARCH = 200;
const MAX_VALUE_CHARS = 120;

/**
 * The list's state as the export's query string: each filter value as its own
 * parameter, `q` the search text, `view`, and `accepted=1` while finished
 * requests are shown.
 */
export function listExportQuery<K extends string>(keys: readonly K[], s: ListExportState<K>): string {
    const params = new URLSearchParams();
    for (const key of keys) for (const value of s.state[key] ?? []) params.append(key, value);
    if (s.search.trim()) params.set('q', s.search.trim());
    params.set('view', s.view);
    if (s.showFinished) params.set('accepted', '1');
    return params.toString();
}

export class ListExportQueryError extends Error {}

/**
 * The export's query back into the list's state, refusing anything the list
 * never sends: an unknown parameter, too many values, too long a value.
 */
export function parseListExportQuery<K extends string>(
    keys: readonly K[],
    params: URLSearchParams,
): ListExportState<K> {
    const known = new Set<string>([...keys, 'q', 'view', 'accepted']);
    for (const name of new Set(params.keys())) {
        if (!known.has(name)) throw new ListExportQueryError(`Unknown parameter: ${name.slice(0, 40)}`);
    }
    const state: Partial<Record<K, string[]>> = {};
    for (const key of keys) {
        const values = params.getAll(key);
        if (values.length === 0) continue;
        if (values.length > EXPORT_QUERY_MAX_VALUES) throw new ListExportQueryError(`Too many values for ${key}`);
        if (values.some((v) => v.length === 0 || v.length > MAX_VALUE_CHARS)) {
            throw new ListExportQueryError(`A value for ${key} is empty or too long`);
        }
        state[key] = values;
    }
    const singles = ['q', 'view', 'accepted'].map((n) => params.getAll(n));
    if (singles.some((v) => v.length > 1)) throw new ListExportQueryError('A switch is given twice');
    const search = params.get('q') ?? '';
    if (search.length > EXPORT_QUERY_MAX_SEARCH) throw new ListExportQueryError('The search text is too long');
    const view = params.get('view') ?? 'TEAM';
    if (view !== 'MINE' && view !== 'TEAM') throw new ListExportQueryError('Unknown view');
    const accepted = params.get('accepted');
    if (accepted !== null && accepted !== '1') throw new ListExportQueryError('Unknown accepted switch');
    return { state, search, view, showFinished: accepted === '1' };
}
