/**
 * The PM module's change-notice collector (Islestone; module map, F2;
 * Islestone's owner decisions 427 and 437).
 *
 * Every writer of a module table a live view shows records a content-free
 * notice into the collector of the transaction it writes in; nothing is
 * published inside the transaction. The module's transaction wrappers
 * (`runInPmContext`, `runInPmReadContext` in `../db-context.ts`) open one
 * collector per transaction, bound to its client, and:
 *
 *   1. before the commit, `resolveCollectedNotices` turns each `rows` intent
 *      into notices through the resolver its repository supplied (a work item
 *      written by an `updateMany` whose project and version the writer did not
 *      read, a review row's item, a page's tree), one statement per resolver
 *      per transaction, so a notice carries what was committed;
 *   2. after the commit, `publishCollectedNotices` coalesces them (one notice
 *      per id and kind, the highest version; more than 50 item notices for one
 *      project become one `resync`), passes them through the workspace's rate
 *      (`./notice-rate.ts`) and publishes them through the ONE publish
 *      function, `publishChangeNotices`;
 *   3. then runs the work deferred to after the commit (`deferAfterCommit`).
 *
 * A rolled-back or thrown transaction publishes nothing: its collector is
 * dropped with it. `runInPmReadContext` binds a refusing collector (a read
 * never records). A write through a client no wrapper bound is counted
 * `unbound` and dropped: the module never writes outside its wrappers.
 * Recording never throws into the write it describes, except inside a read
 * context, which is a programming error.
 *
 * Islestone resolved work items and projects by SQL inside the collector;
 * here the collector knows no table, and each repository supplies its rows'
 * resolver (`rowNotices`), so the module's SQL stays in its repositories and
 * this file ships before any of them.
 *
 * Server-only. Adapted from Islestone (`src/lib/live/collector.ts`), same
 * licensor.
 */
import { logger } from '@/lib/observability/logger';

import { recordPmNotices } from './metrics';
import { admitNotices } from './notice-rate';
import { ChangeNoticeSchema, type ChangeNotice } from './notice-schema';
import { NOTICE_BATCH_MAX, publishChangeNotices } from './publish';

// ─── Intents ─────────────────────────────────────────────────────────

/**
 * Reads, in the transaction, what some rows a write knows by id name (a work
 * item's project and version, a review row's item, a page's tree) and answers
 * the notices they come to. Each repository owns its resolver, so the SQL
 * stays in the repository that owns the table. One statement per resolver per
 * transaction, whatever the number of writes.
 */
export type RowResolver = (db: { $queryRaw: (...args: never[]) => Promise<unknown> }, tenantId: string, keys: readonly string[]) => Promise<ChangeNotice[]>;

/** A write that knows its rows but not what they come to: resolved before the commit. */
export interface RowIntent {
    kind: 'rows';
    resolve: RowResolver;
    keys: readonly string[];
}

export type NoticeIntent = ChangeNotice | RowIntent;

/** Intents some rows come to, through the owning repository's resolver. */
export function rowNotices(resolve: RowResolver, keys: readonly string[]): RowIntent[] {
    return keys.length > 0 ? [{ kind: 'rows', resolve, keys: [...new Set(keys)] }] : [];
}

/** `notification` notices for several people (the bell's). */
export function notificationNotices(userIds: readonly string[]): ChangeNotice[] {
    return [...new Set(userIds)].map((userId) => ({ kind: 'notification' as const, userId }));
}

/** `access` notices for several people (their access to the module changed). */
export function accessNotices(userIds: readonly string[]): ChangeNotice[] {
    return [...new Set(userIds)].map((userId) => ({ kind: 'access' as const, userId }));
}

/**
 * Publish `access` notices for a change Platform has already committed
 * (`./access-changes.ts`): it was made in Platform's transaction, which binds
 * no collector. The one publish outside a collected transaction. Never throws.
 */
export async function publishAccessNotices(tenantId: string, userIds: readonly string[]): Promise<void> {
    const notices = accessNotices(userIds);
    recordPmNotices('access', (await publishChangeNotices(tenantId, notices)) ? 'published' : 'failed', notices.length);
}

// ─── The collector ───────────────────────────────────────────────────

/** More intents than this in one transaction are counted and dropped; coalescing bounds what is published. */
export const NOTICE_INTENT_MAX = 20_000;

/** More item notices than this for one project in one transaction become one `resync`. */
export const RESYNC_THRESHOLD = 50;

export class NoticeCollector {
    readonly intents: NoticeIntent[] = [];
    overflow = 0;
    resolved: ChangeNotice[] | null = null;
    /** Writes that belong to the transaction and are made once, at its end (`deferBeforeCommit`). */
    readonly beforeCommit: Array<() => Promise<void>> = [];
    /** Work to run once the transaction has committed, never before and never after a rollback. */
    readonly afterCommit: Array<() => Promise<void> | void> = [];

    constructor(
        readonly tenantId: string,
        readonly mode: 'collect' | 'refuse' = 'collect',
    ) {}
}

const BOUND = new WeakMap<object, NoticeCollector>();

/** Open a collector bound to a transaction client (`runInPmContext`). */
export function openNoticeCollector(tx: object, tenantId: string): NoticeCollector {
    const collector = new NoticeCollector(tenantId);
    BOUND.set(tx, collector);
    return collector;
}

/** Unbind a client's collector: the module's part of a transaction Platform opened has ended (`runPmPartOfTransaction`). */
export function closeNoticeCollector(tx: object): void {
    BOUND.delete(tx);
}

/** Bind a collector that refuses every record (`runInPmReadContext`). */
export function refuseNotices(tx: object, tenantId: string): void {
    BOUND.set(tx, new NoticeCollector(tenantId, 'refuse'));
}

/** The collector bound to a client, if any. */
export function collectorOf(db: unknown): NoticeCollector | undefined {
    return typeof db === 'object' && db !== null ? BOUND.get(db) : undefined;
}

/**
 * Record notices of a write into the collector of the transaction `db`
 * belongs to. Call it in the same function as the write, after it. Never
 * throws for a missing collector; throws in a read context.
 */
export function recordNotice(db: unknown, tenantId: string, ...intents: NoticeIntent[]): void {
    if (intents.length === 0) return;
    const collector = collectorOf(db);
    if (!collector) {
        // No module wrapper bound this client: the write is outside the
        // module's transactions, which the module never does. Counted.
        for (const i of intents) recordPmNotices(i.kind, 'unbound');
        return;
    }
    if (collector.mode === 'refuse') throw new Error('recordNotice: a read context records no change notice');
    if (collector.tenantId !== tenantId) {
        // Row-level security makes this unreachable; never publish a notice
        // on a workspace the transaction is not bound to.
        logger.warn('PM change notice for another workspace dropped', { component: 'pm-change-notices' });
        for (const i of intents) recordPmNotices(i.kind, 'dropped');
        return;
    }
    for (const intent of intents) {
        if (collector.intents.length >= NOTICE_INTENT_MAX) {
            collector.overflow++;
            recordPmNotices(intent.kind, 'dropped');
            continue;
        }
        collector.intents.push(intent);
    }
}

/**
 * Make a write of the transaction `db` belongs to at its end, just before the
 * commit: what many places of one transaction gather and one statement writes
 * (the automation outbox, A35a). It is part of the change, never a courtesy to
 * it: `fn` failing rolls the transaction back, and a client no collecting
 * wrapper bound, or another workspace's, is a programming error and throws.
 */
export function deferBeforeCommit(db: unknown, tenantId: string, fn: () => Promise<void>): void {
    const collector = collectorOf(db);
    if (!collector) throw new Error('deferBeforeCommit: the transaction was not opened by runInPmContext');
    if (collector.mode === 'refuse') throw new Error('deferBeforeCommit: a read context writes nothing');
    if (collector.tenantId !== tenantId) throw new Error('deferBeforeCommit: the transaction is bound to another workspace');
    collector.beforeCommit.push(fn);
}

/** Before the commit: the deferred writes, in the order they were given, those a deferred write defers included. A failure is the transaction's. */
export async function runBeforeCommit(collector: NoticeCollector): Promise<void> {
    for (let fn = collector.beforeCommit.shift(); fn; fn = collector.beforeCommit.shift()) await fn();
}

/**
 * Run `fn` after the commit of the transaction `db` belongs to. Answers
 * `false` when no collecting wrapper bound `db` (or it is a read context), so
 * the caller does the work at once. Never throws.
 */
export function deferAfterCommit(db: unknown, tenantId: string, fn: () => Promise<void> | void): boolean {
    const collector = collectorOf(db);
    if (!collector || collector.mode === 'refuse') return false;
    if (collector.tenantId !== tenantId) {
        logger.warn('PM after-commit work for another workspace dropped', { component: 'pm-change-notices' });
        return true;
    }
    collector.afterCommit.push(fn);
    return true;
}

/** After the commit: run the deferred work in the order it was recorded. Never throws. */
export async function runAfterCommit(collector: NoticeCollector): Promise<void> {
    if (collector.mode === 'refuse') return;
    for (const fn of collector.afterCommit.splice(0)) {
        try {
            await fn();
        } catch (err) {
            logger.warn('PM after-commit work failed', {
                component: 'pm-change-notices',
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
}

// ─── Before the commit: resolve rows ─────────────────────────────────

/**
 * Resolve the collector's intents into notices, inside the transaction,
 * before it commits: each `rows` intent through its repository's resolver,
 * one statement per resolver whatever the number of writes; every notice
 * checked against the strict schema. Never throws: a failed resolution
 * publishes what was complete and logs.
 */
export async function resolveCollectedNotices(tx: object, collector: NoticeCollector): Promise<void> {
    if (collector.mode === 'refuse' || collector.intents.length === 0) {
        collector.resolved = [];
        return;
    }
    const byResolver = new Map<RowResolver, Set<string>>();
    const out: ChangeNotice[] = [];
    for (const i of collector.intents) {
        if (i.kind === 'rows') {
            const keys = byResolver.get(i.resolve) ?? new Set<string>();
            for (const k of i.keys) keys.add(k);
            byResolver.set(i.resolve, keys);
        } else {
            out.push(i);
        }
    }
    const query = (tx as { $queryRaw?: (...args: never[]) => Promise<unknown> }).$queryRaw;
    for (const [resolve, keys] of byResolver) {
        if (!query) {
            recordPmNotices('rows', 'dropped', keys.size);
            continue;
        }
        try {
            const db = { $queryRaw: ((...args: never[]) => query.apply(tx, args)) as (...args: never[]) => Promise<unknown> };
            // guardrail-allow: n+1 — one statement per resolver (a repository's rows), not per row.
            out.push(...(await resolve(db, collector.tenantId, [...keys])));
        } catch (err) {
            logger.warn('PM change notices of some rows not resolved; their writes stand', {
                component: 'pm-change-notices',
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    const checked: ChangeNotice[] = [];
    for (const n of out) {
        const parsed = ChangeNoticeSchema.safeParse(n);
        if (parsed.success) checked.push(parsed.data);
        else recordPmNotices(n.kind, 'dropped');
    }
    collector.resolved = checked;
}

// ─── After the commit: coalesce, rate, publish ───────────────────────

const ITEM_KINDS = new Set(['workItem', 'workItemOrder', 'workItemPart']);

function keyOf(n: ChangeNotice): string {
    switch (n.kind) {
        case 'access':
        case 'notification':
            return `${n.kind}:${n.userId}`;
        case 'page':
            // A page that changes trees is told to both.
            return `page:${n.op}:${n.pageId}:${n.projectId ?? ''}`;
        case 'workItem':
        case 'workItemOrder':
            return `${n.kind}:${n.id}`;
        case 'workItemPart':
            return `workItemPart:${n.id}:${n.part}`;
        case 'resync':
            return `resync:${n.projectId}`;
        case 'pageTree':
            return `pageTree:${n.projectId ?? ''}`;
        default:
            return `${n.kind}:${n.id}`;
    }
}

/**
 * One transaction's notices, coalesced (pure): one notice per id and kind
 * (the last operation, the highest version, a move's first project kept), a
 * `workItemOrder` dropped beside a `workItem` of the same item (its row
 * carries the order), and more than {@link RESYNC_THRESHOLD} item notices for
 * one project replaced by one `resync` of it (and of the projects its moved
 * items came from). Order of first appearance is kept.
 */
export function coalesceNotices(notices: readonly ChangeNotice[], threshold: number = RESYNC_THRESHOLD): ChangeNotice[] {
    const byKey = new Map<string, ChangeNotice>();
    for (const n of notices) {
        const key = keyOf(n);
        const prev = byKey.get(key);
        if (!prev) {
            byKey.set(key, n);
            continue;
        }
        if (n.kind === 'workItem' && prev.kind === 'workItem') {
            const fromProjectId = prev.fromProjectId ?? n.fromProjectId;
            const merged: ChangeNotice = {
                kind: 'workItem',
                op: n.op,
                id: n.id,
                projectId: n.projectId,
                version: Math.max(prev.version, n.version),
                ...(fromProjectId && fromProjectId !== n.projectId ? { fromProjectId } : {}),
            };
            byKey.set(key, merged);
        } else if (n.kind === 'project' && prev.kind === 'project') {
            byKey.set(key, { ...n, version: Math.max(prev.version, n.version) });
        } else {
            // The later operation is what the rows now say.
            byKey.set(key, n);
        }
    }
    let out = [...byKey.values()];
    const withRow = new Set(out.filter((n) => n.kind === 'workItem').map((n) => (n as { id: string }).id));
    out = out.filter((n) => !(n.kind === 'workItemOrder' && withRow.has(n.id)));

    const perProject = new Map<string, number>();
    for (const n of out) {
        if (!ITEM_KINDS.has(n.kind)) continue;
        const projectId = (n as { projectId: string }).projectId;
        perProject.set(projectId, (perProject.get(projectId) ?? 0) + 1);
    }
    const resynced = new Set(out.filter((n) => n.kind === 'resync').map((n) => (n as { projectId: string }).projectId));
    for (const [projectId, count] of perProject) if (count > threshold) resynced.add(projectId);
    if (resynced.size === 0) return out;

    const extra = new Set<string>();
    const kept: ChangeNotice[] = [];
    for (const n of out) {
        if (ITEM_KINDS.has(n.kind) && resynced.has((n as { projectId: string }).projectId)) {
            if (n.kind === 'workItem' && n.fromProjectId && !resynced.has(n.fromProjectId)) extra.add(n.fromProjectId);
            continue;
        }
        if (n.kind === 'resync') continue;
        kept.push(n);
    }
    for (const projectId of [...resynced, ...extra]) kept.push({ kind: 'resync', projectId });
    return kept;
}

function countByKind(notices: readonly { kind: string }[]): Map<string, number> {
    const m = new Map<string, number>();
    for (const n of notices) m.set(n.kind, (m.get(n.kind) ?? 0) + 1);
    return m;
}

async function publishNotices(tenantId: string, notices: readonly ChangeNotice[]): Promise<void> {
    if (notices.length === 0) return;
    const coalesced = coalesceNotices(notices);
    const before = countByKind(notices);
    const afterCoalesce = countByKind(coalesced);
    for (const [kind, n] of before) recordPmNotices(kind, 'coalesced', n - (afterCoalesce.get(kind) ?? 0));
    const { admitted, dropped } = admitNotices(tenantId, coalesced);
    for (const [kind, n] of countByKind(dropped)) recordPmNotices(kind, 'dropped', n);
    const batch = admitted.slice(0, NOTICE_BATCH_MAX);
    for (const [kind, n] of countByKind(admitted.slice(NOTICE_BATCH_MAX))) recordPmNotices(kind, 'dropped', n);
    if (batch.length === 0) return;
    const ok = await publishChangeNotices(tenantId, batch);
    for (const [kind, n] of countByKind(batch)) recordPmNotices(kind, ok ? 'published' : 'failed', n);
}

/**
 * After the commit: publish what the collector resolved. Never throws (the
 * write has committed; a notice is never needed for correctness).
 */
export async function publishCollectedNotices(collector: NoticeCollector): Promise<void> {
    if (collector.mode === 'refuse') return;
    const notices = collector.resolved ?? [];
    if (notices.length === 0) return;
    try {
        await publishNotices(collector.tenantId, notices);
    } catch (err) {
        logger.warn('PM change notices not published; the re-check and the revalidations catch up', {
            component: 'pm-change-notices',
            error: err instanceof Error ? err.message : String(err),
        });
    }
}
