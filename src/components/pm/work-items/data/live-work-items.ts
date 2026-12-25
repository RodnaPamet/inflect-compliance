/**
 * The live views' work-item handler (Islestone module A28b; Islestone's
 * `live-work-items.ts`, sub-phase 4.3b, same licensor; its ADR 0005 §3 and §4
 * and owner decisions 429 to 431). Loaded on demand by `useLiveWorkItems` the
 * first time a tab hears a work-item notice, so no page's first load carries it.
 *
 * A notice names an item and nothing else; what changed is read under the
 * reader's own key and visibility, and placed through the reads the views
 * already share (`work-item-cache.ts`'s registries and the SWR cache):
 *
 *   - **`workItem`** (decision 430). An echo is dropped: a notice whose
 *     version is at most every copy the tab holds (the writing tab's own
 *     write, or one already placed). A notice for an item with a write in
 *     flight here waits for the write to settle, then is judged again. Ids
 *     are collected for 250 ms (at most 100) and read once
 *     (`GET /pm/work-items/rows?ids=`), only when a mounted list, timeline or
 *     calendar holds the item or may hold its project. Each row is placed by
 *     `live-place.ts`; where the client cannot tell whether a row belongs,
 *     the list route is asked with the list's own filters and the ids, once
 *     per distinct filters per batch. `access: 'none'` takes the row out of
 *     everything. A mounted detail of a newer version is read again (its
 *     description and fields are not on the row). A `delete` takes the row
 *     out at once. The Deleted view is read again on any of them.
 *   - **`workItemOrder`** reads the row and places it (its `sortKey` moved
 *     without a version).
 *   - **`workItemPart`** reads the mounted detail's section again, debounced
 *     500 ms; a part shown on the row (labels, review, fields, watchers,
 *     sub-items, its agent) also reads the row, placed even at the same version.
 *     A row handed to an agent the "Delegate" filter does not offer yet reads
 *     the filter's agents again (6.3b).
 *   - **`resync`** reads every mounted list, timeline, calendar and detail
 *     that may hold the project again, after a random 0 to 2 seconds.
 *   - **`project`, `cycle`, `milestone`** read again the lists, timelines and
 *     calendars they may change (an archived project's items leave the
 *     lists; a cycle's dates move `cycleId=current`).
 *
 * The workload is not live (decision 429): it reads again on focus. Nothing
 * here writes to the server.
 */
import type { Cache, ScopedMutator } from 'swr';

import { apiGet } from '@/lib/api-client';
import type { ChangeNotice, WorkItemPart } from '@/lib/pm/live/notice-schema';
import { WORK_ITEM_IDS_FILTER_MAX, WORK_ITEM_ROWS_MAX, type WorkItemRowAnswer } from '@/lib/pm/work-items/rows';
import type { WorkItemDetailData, WorkItemPage } from '@/lib/pm/work-items/types';

import { itemWriteInFlight, itemWritesSettled } from './item-write-queue';
import { DELEGATES_IN_USE_PATH, type DelegatesInUse } from './use-delegates-in-use';
import { listQueryString, normaliseFilters, type WorkItemListFilters } from './list-filters';
import {
    changeId,
    mayHoldProject,
    planCalendarChange,
    planChanges,
    planListChanges,
    planTimelineChange,
    type RowChange,
} from './live-place';
import { liveSurfaces, workItemDetailPath, type RegisteredCalendar, type RegisteredList, type RegisteredTimeline } from './work-item-cache';

/** Ids are collected this long before one rows read (decision 430). */
export const ROW_BATCH_MS = 250;
/** A part's sections are re-read after this long without another (decision 430). */
export const PART_DEBOUNCE_MS = 500;
/** A `resync` is spread over this long, so a workspace's tabs do not arrive together. */
export const RESYNC_SPREAD_MS = 2_000;

/** What the handler reaches: the tab's workspace and its one SWR cache. */
export interface LiveEnv {
    apiUrl: (path: string) => string;
    mutate: ScopedMutator;
    cache: Cache;
    /** Test seams. */
    random?: () => number;
    get?: <T>(url: string) => Promise<T>;
}

/** The parts whose change shows on the list row: the row is read again even at the same version. */
const ROW_PARTS: ReadonlySet<WorkItemPart> = new Set<WorkItemPart>(['labels', 'review', 'fields', 'watchers', 'subItems', 'attachments', 'delegate']);

/** The detail's sections a part re-reads, under `/pm/work-items/<id>` (`''` is the detail itself). */
export const PART_SECTIONS: Readonly<Record<WorkItemPart, readonly string[]>> = {
    comments: ['/comments', '/activity'],
    activity: ['/activity'],
    watchers: ['/watchers', '/activity'],
    links: ['/links', '/activity'],
    relations: ['/relations', '/why-late', '/activity'],
    labels: ['', '/activity'],
    review: ['/review', '', '/activity'],
    fields: ['', '/activity'],
    subItems: ['', '/activity'],
    attachments: ['/attachments', '/comments', '/activity'],
    delegate: ['/delegate', '', '/activity'],
};

interface PendingRow {
    force: boolean;
    projectIds: Set<string>;
    /** The highest version a notice named (none for an order or a part). */
    version?: number;
}

let env: LiveEnv | null = null;
let lastNotice: ChangeNotice | null = null;
const pendingRows = new Map<string, PendingRow>();
const pendingParts = new Map<string, Set<WorkItemPart>>();
let rowTimer: ReturnType<typeof setTimeout> | null = null;
let partTimer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> | null = null;

const deletedPath = '/pm/work-items/deleted';

function fetchJson<T>(url: string): Promise<T> {
    if (env?.get) return env.get<T>(url);
    return apiGet<T>(url);
}

/** Revalidate one tenant-relative read, if a component has it mounted (SWR fetches only those). */
function revalidateRead(path: string): void {
    if (!env) return;
    void env.mutate(env.apiUrl(path));
}

/** Does the mounted Deleted view hold this item (a restore takes it out of the list)? */
function deletedViewHolds(id: string): boolean {
    if (!env) return false;
    const data = env.cache.get(env.apiUrl(deletedPath))?.data as { rows?: Array<{ id: string }> } | undefined;
    return !!data?.rows?.some((r) => r.id === id);
}

function detailOf(id: string): WorkItemDetailData | undefined {
    if (!env) return undefined;
    return env.cache.get(env.apiUrl(workItemDetailPath(id)))?.data as WorkItemDetailData | undefined;
}

/** Every version of the item the tab holds, across its mounted reads. */
function heldVersions(id: string): number[] {
    const out: number[] = [];
    const { lists, timelines, calendars } = liveSurfaces();
    for (const list of lists) {
        for (const page of list.pages() ?? []) {
            const row = page.items.find((r) => r.id === id);
            if (row) out.push(row.version);
        }
    }
    for (const timeline of timelines) {
        const row = timeline.current()?.rows.find((r) => r.id === id);
        if (row) out.push(row.version);
    }
    for (const calendar of calendars) {
        const item = calendar.current()?.items.find((i) => i.id === id);
        if (item) out.push(item.version);
    }
    const detail = detailOf(id);
    if (detail) out.push(detail.version);
    return out;
}

/** An echo: the tab holds the item and every copy is as new as the notice. */
export function isEcho(id: string, version: number): boolean {
    const held = heldVersions(id);
    return held.length > 0 && held.every((v) => v >= version);
}

function queueRow(id: string, projectIds: readonly string[], force: boolean, version?: number): void {
    const entry = pendingRows.get(id) ?? { force: false, projectIds: new Set<string>() };
    entry.force ||= force;
    if (version !== undefined) entry.version = Math.max(entry.version ?? 0, version);
    for (const p of projectIds) entry.projectIds.add(p);
    pendingRows.set(id, entry);
    scheduleRows(ROW_BATCH_MS);
}

function queuePart(id: string, part: WorkItemPart): void {
    const set = pendingParts.get(id) ?? new Set<WorkItemPart>();
    set.add(part);
    pendingParts.set(id, set);
    if (partTimer) clearTimeout(partTimer);
    partTimer = setTimeout(flushParts, PART_DEBOUNCE_MS);
}

/** Take the row out of every mounted read at once (a delete, or a row the reader may no longer see). */
function removeEverywhere(id: string): void {
    const change: RowChange = { access: 'none', id };
    const { lists, timelines, calendars, refs } = liveSurfaces();
    for (const list of lists) list.update((pages) => planListChanges(pages, list.filters, [change]).pages);
    for (const timeline of timelines) timeline.update((current) => planChanges(current, timeline.filters, [change], planTimelineChange).data);
    for (const calendar of calendars) calendar.update((current) => planChanges(current, calendar.filters, [change], planCalendarChange).data);
    for (const r of refs) if (r.holds(id)) r.revalidate();
}

/** Does any mounted list, timeline or calendar hold the item or may hold one of these projects? */
function anySurfaceMayTake(id: string, projectIds: Iterable<string>): boolean {
    const ids = [...projectIds];
    const { lists, timelines, calendars } = liveSurfaces();
    for (const list of lists) {
        if (mayHoldProject(list.filters, ids)) return true;
        if (list.pages()?.some((p) => p.items.some((r) => r.id === id))) return true;
    }
    for (const timeline of timelines) if (mayHoldProject(timeline.filters, ids) || timeline.current()?.rows.some((r) => r.id === id)) return true;
    for (const calendar of calendars) if (mayHoldProject(calendar.filters, ids) || calendar.current()?.items.some((i) => i.id === id)) return true;
    return false;
}

/** The query that names a list's membership (order and direction do not change it). */
function membershipKey(filters: WorkItemListFilters): string {
    const { order: _o, dir: _d, ...rest } = normaliseFilters(filters);
    void _o;
    void _d;
    return listQueryString(rest);
}

/** Ask the list route which of `ids` a list with these filters holds (decision 430). */
async function askList(filters: WorkItemListFilters, ids: readonly string[]): Promise<Map<string, 'yes' | 'no'>> {
    const known = new Map<string, 'yes' | 'no'>();
    const chunk = ids.slice(0, WORK_ITEM_IDS_FILTER_MAX);
    const query = listQueryString(filters, { ids: chunk.join(','), limit: String(WORK_ITEM_IDS_FILTER_MAX) });
    const page = await fetchJson<WorkItemPage>(env!.apiUrl(`/pm/work-items?${query}`));
    const holds = new Set(page.items.map((r) => r.id));
    for (const id of chunk) known.set(id, holds.has(id) ? 'yes' : 'no');
    return known;
}

/** Read the "Delegate" filter's agents again when a row names one it does not offer (6.3b). */
function offerNewAgents(rows: readonly WorkItemRowAnswer[]): void {
    const offered = env?.cache.get(env.apiUrl(DELEGATES_IN_USE_PATH))?.data as DelegatesInUse | undefined;
    if (!offered) return;
    const ids = new Set(offered.items.map((a) => a.id));
    if (rows.some((r) => r.access === 'read' && r.delegate && !ids.has(r.delegate.agentId))) revalidateRead(DELEGATES_IN_USE_PATH);
}

/** One batch: read the rows, place them, ask what cannot be decided. */
async function placeBatch(batch: Map<string, PendingRow>): Promise<void> {
    if (!env) return;
    const needRead = [...batch].filter(([id, p]) => anySurfaceMayTake(id, p.projectIds)).map(([id]) => id);
    // A mounted detail of an older version, or a part on it, is read again whatever the lists need.
    for (const [id, pending] of batch) {
        const detail = detailOf(id);
        if (detail && (pending.force || pending.version === undefined || detail.version < pending.version)) revalidateRead(workItemDetailPath(id));
    }
    // A page's chips read their own refs (decision 429).
    for (const r of liveSurfaces().refs) {
        if (![...batch.keys()].some((id) => r.holds(id))) continue;
        r.revalidate();
    }
    if (needRead.length === 0) return;
    const { rows } = await fetchJson<{ rows: WorkItemRowAnswer[] }>(env.apiUrl(`/pm/work-items/rows?ids=${needRead.map(encodeURIComponent).join(',')}`));
    offerNewAgents(rows);
    const changes: RowChange[] = rows.map((answer) =>
        answer.access === 'none' ? { access: 'none', id: answer.id } : { access: 'read', row: answer, force: batch.get(answer.id)?.force === true },
    );
    const { lists, timelines, calendars } = liveSurfaces();

    // First pass: place what the client can decide, and collect what it cannot.
    const asks = new Map<string, { filters: WorkItemListFilters; ids: Set<string> }>();
    const wantAsk = (filters: WorkItemListFilters, ids: readonly string[]) => {
        if (ids.length === 0) return;
        const key = membershipKey(filters);
        const entry = asks.get(key) ?? { filters, ids: new Set<string>() };
        for (const id of ids) entry.ids.add(id);
        asks.set(key, entry);
    };
    const listAsks = new Map<RegisteredList, string[]>();
    for (const list of lists) {
        const pages = list.pages();
        if (!pages) continue;
        const plan = planListChanges(pages, list.filters, changes);
        if (plan.pages !== pages) list.update((current) => planListChanges(current, list.filters, changes).pages);
        if (plan.revalidate) {
            list.revalidate();
            continue;
        }
        if (plan.ask.length === 0) continue;
        // Only the item list answers the ids filter; another list's path is read again.
        if (list.path !== '/pm/work-items') {
            list.revalidate();
            continue;
        }
        listAsks.set(list, plan.ask);
        wantAsk(list.filters, plan.ask);
    }
    const timelineAsks = new Map<RegisteredTimeline, string[]>();
    for (const timeline of timelines) {
        const current = timeline.current();
        if (!current) continue;
        const plan = planChanges(current, timeline.filters, changes, planTimelineChange);
        if (plan.data !== current) timeline.update((c) => planChanges(c, timeline.filters, changes, planTimelineChange).data);
        if (plan.revalidate) {
            timeline.revalidate();
            continue;
        }
        if (plan.ask.length) {
            timelineAsks.set(timeline, plan.ask);
            wantAsk(timeline.filters, plan.ask);
        }
    }
    const calendarAsks = new Map<RegisteredCalendar, string[]>();
    for (const calendar of calendars) {
        const current = calendar.current();
        if (!current) continue;
        const plan = planChanges(current, calendar.filters, changes, planCalendarChange);
        if (plan.data !== current) calendar.update((c) => planChanges(c, calendar.filters, changes, planCalendarChange).data);
        if (plan.revalidate) {
            calendar.revalidate();
            continue;
        }
        if (plan.ask.length) {
            calendarAsks.set(calendar, plan.ask);
            wantAsk(calendar.filters, plan.ask);
        }
    }
    if (asks.size === 0) return;

    // Second pass: the list route said which ids each set of filters holds.
    const answers = new Map<string, Map<string, 'yes' | 'no'>>();
    await Promise.all(
        [...asks].map(async ([key, { filters, ids }]) => {
            try {
                answers.set(key, await askList(filters, [...ids]));
            } catch {
                answers.set(key, new Map());
            }
        }),
    );
    const askedChanges = (ids: readonly string[]) => changes.filter((c) => ids.includes(changeId(c)));
    for (const [list, ids] of listAsks) {
        const known = answers.get(membershipKey(list.filters));
        if (!known || ids.some((id) => !known.has(id))) {
            list.revalidate();
            continue;
        }
        const pages = list.pages();
        const plan = pages ? planListChanges(pages, list.filters, askedChanges(ids), known) : null;
        list.update((current) => planListChanges(current, list.filters, askedChanges(ids), known).pages);
        if (plan?.revalidate) {
            list.revalidate();
        }
    }
    for (const [timeline, ids] of timelineAsks) {
        const known = answers.get(membershipKey(timeline.filters));
        const current = timeline.current();
        const plan = known && current ? planChanges(current, timeline.filters, askedChanges(ids), planTimelineChange, known) : null;
        if (!plan || plan.revalidate || ids.some((id) => !known!.has(id))) {
            timeline.revalidate();
            continue;
        }
        timeline.update((c) => planChanges(c, timeline.filters, askedChanges(ids), planTimelineChange, known).data);
    }
    for (const [calendar, ids] of calendarAsks) {
        const known = answers.get(membershipKey(calendar.filters));
        const current = calendar.current();
        const plan = known && current ? planChanges(current, calendar.filters, askedChanges(ids), planCalendarChange, known) : null;
        if (!plan || plan.revalidate || ids.some((id) => !known!.has(id))) {
            calendar.revalidate();
            continue;
        }
        calendar.update((c) => planChanges(c, calendar.filters, askedChanges(ids), planCalendarChange, known).data);
    }
}

/** Ask for the waiting rows in `ms`, unless none wait or a batch is already due. */
function scheduleRows(ms: number): void {
    if (pendingRows.size > 0 && !rowTimer) rowTimer = setTimeout(() => void flushRows(), ms);
}

async function flushRows(): Promise<void> {
    rowTimer = null;
    // One batch at a time: a batch's reads finish before the next is taken.
    if (flushing) {
        await flushing;
        scheduleRows(ROW_BATCH_MS);
        return;
    }
    const batch = new Map<string, PendingRow>();
    for (const [id, pending] of pendingRows) {
        if (batch.size >= WORK_ITEM_ROWS_MAX) break;
        batch.set(id, pending);
    }
    for (const id of batch.keys()) pendingRows.delete(id);
    flushing = placeBatch(batch)
        .catch(() => {
            // The read failed: what is mounted revalidates on focus and on the next resync.
        })
        .finally(() => {
            flushing = null;
        });
    await flushing;
    scheduleRows(0);
}

function flushParts(): void {
    partTimer = null;
    if (!env) return;
    const parts = new Map(pendingParts);
    pendingParts.clear();
    const { lists, timelines } = liveSurfaces();
    for (const [id, set] of parts) {
        const sections = new Set<string>();
        for (const part of set) for (const section of PART_SECTIONS[part]) sections.add(section);
        for (const section of sections) {
            // The detail itself only when it is loaded; a section only if mounted (SWR's rule).
            if (section === '' && !detailOf(id)) continue;
            revalidateRead(`${workItemDetailPath(id)}${section}`);
        }
        // A relation moves the timeline's links; a sub-item the item's sub-items table.
        if (set.has('relations')) for (const t of timelines) if (t.current()?.rows.some((r) => r.id === id)) t.revalidate();
        if (set.has('subItems')) {
            for (const list of lists) {
                if (list.filters.parentId !== id) continue;
                list.revalidate();
            }
        }
    }
}

/** Re-read what may hold a project's items (a `resync`, a project's or a cycle's change). */
function revalidateScope(match: (filters: WorkItemListFilters) => boolean, projectId: string | null): void {
    if (!env) return;
    const { lists, timelines, calendars, refs } = liveSurfaces();
    for (const list of lists) {
        if (!match(list.filters)) continue;
        list.revalidate();
    }
    for (const t of timelines) if (match(t.filters)) t.revalidate();
    for (const c of calendars) if (match(c.filters)) c.revalidate();
    if (projectId) {
        for (const r of refs) r.revalidate();
        // Every loaded detail of the project.
        const prefix = env.apiUrl('/pm/work-items/');
        void env.mutate((key) => {
            if (typeof key !== 'string' || !key.startsWith(prefix)) return false;
            const data = env!.cache.get(key)?.data as Partial<WorkItemDetailData> | undefined;
            return !!data?.id && data.projectId === projectId && key === env!.apiUrl(workItemDetailPath(data.id));
        });
    }
    revalidateRead(deletedPath);
}

/** Hear one notice (every listening hook calls this; the same notice is handled once). */
export function hearWorkItemNotice(notice: ChangeNotice, nextEnv: LiveEnv): void {
    env = nextEnv;
    if (notice === lastNotice) return;
    lastNotice = notice;
    handle(notice);
}

function handle(notice: ChangeNotice): void {
    if (!env) return;
    switch (notice.kind) {
        case 'workItem': {
            if (notice.op === 'delete') {
                removeEverywhere(notice.id);
                if (detailOf(notice.id)) revalidateRead(workItemDetailPath(notice.id));
                revalidateRead(deletedPath);
                return;
            }
            if (itemWriteInFlight(notice.id)) {
                // Judged again once this tab's own write has answered.
                void itemWritesSettled(notice.id).then(() => handle(notice));
                return;
            }
            if (isEcho(notice.id, notice.version)) return;
            queueRow(notice.id, notice.fromProjectId ? [notice.projectId, notice.fromProjectId] : [notice.projectId], false, notice.version);
            // A restore takes an item out of the Deleted view.
            if (deletedViewHolds(notice.id)) revalidateRead(deletedPath);
            return;
        }
        case 'workItemOrder':
            queueRow(notice.id, [notice.projectId], true);
            return;
        case 'workItemPart':
            queuePart(notice.id, notice.part);
            if (ROW_PARTS.has(notice.part)) queueRow(notice.id, [notice.projectId], true);
            return;
        case 'resync': {
            const projectId = notice.projectId;
            const random = env.random ?? Math.random;
            setTimeout(() => revalidateScope((f) => mayHoldProject(f, [projectId]), projectId), Math.floor(random() * RESYNC_SPREAD_MS));
            return;
        }
        case 'project':
            revalidateScope((f) => mayHoldProject(f, [notice.id]), null);
            return;
        case 'milestone':
            revalidateScope((f) => !!f.milestoneId && mayHoldProject(f, [notice.projectId]), null);
            return;
        case 'cycle':
            revalidateScope((f) => !!f.cycleId, null);
            return;
        default:
            return;
    }
}

/** Test seam: forget every pending batch and timer. */
export function resetLiveWorkItemsForTests(): void {
    if (rowTimer) clearTimeout(rowTimer);
    if (partTimer) clearTimeout(partTimer);
    rowTimer = null;
    partTimer = null;
    pendingRows.clear();
    pendingParts.clear();
    flushing = null;
    lastNotice = null;
    env = null;
}
