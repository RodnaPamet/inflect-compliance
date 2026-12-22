/**
 * Who hears about a change in the PM module (Islestone module A12b;
 * Islestone's emitters in `work-item-shared.ts`, `intake-request.ts` and
 * `intake-jobs.ts`, same licensor).
 *
 * A usecase says what happened, inside its transaction and next to its audit
 * entry (`ringAssigned`, `ringWaitingOn`, `ringWatchers`,
 * `ringIntakeReceived`, `ringIntakeWoken`). Nothing is written there: the
 * bells of one transaction are gathered and written together after it
 * commits, in a transaction of their own, so a rolled-back change rings
 * nobody and a bell that fails never undoes the change (`deferAfterCommit`
 * logs it).
 *
 * Every recipient is checked when the bell is written, not when they were
 * assigned or began to watch: an ACTIVE member whose role in the module sees
 * the item's project, on a live item of a live, unarchived project. The
 * actor is never rung about what they did themselves. An assignment made by
 * an API key, an agent or a job is not the person's own act, so a repeat's
 * nightly copy does ring the owner it is assigned to.
 *
 * In-app only. The emails for an assignment and for "waiting on" need each
 * person's own delivery choice, which arrives with their preferences (A12d).
 */
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { writePmBells, type PmBell } from '@/app-layer/notifications/pm/bells';
import { resolveTenantSlugForLinks, tenantPageLink } from '@/app-layer/notifications/tenant-link';
import { resolveProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { IntakeRepository } from '@/app-layer/repositories/pm/IntakeRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { WorkItemWatcherRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { recordLabel } from '@/lib/notifications/stock-notifications';
import { runInPmContext } from '@/lib/pm/db-context';
import { intakePath } from '@/lib/pm/intake/paths';
import { deferAfterCommit } from '@/lib/pm/live/collector';

// ─── Work items ───────────────────────────────────────────────────────────

/** What kind of change a watcher hears about (Islestone's `WatcherActivityKind`). */
export type WatcherActivity = 'commented' | 'state_changed' | 'assigned' | 'updated' | 'answered';

type WorkItemEvent =
    | { kind: 'PM_WORK_ITEM_ASSIGNED' | 'PM_WORK_ITEM_WAITING_ON'; workItemId: string; userId: string }
    | { kind: 'PM_WORK_ITEM_WATCH_UPDATE'; workItemId: string; activity: WatcherActivity; detail: string; eventId?: string };

/** The events of each open transaction, by its client: one write of bells per commit, whatever the number of items. */
const GATHERED = new WeakMap<object, WorkItemEvent[]>();

function gather(db: PrismaTx, ctx: RequestContext, event: WorkItemEvent): void {
    const gathered = GATHERED.get(db);
    if (gathered) {
        gathered.push(event);
        return;
    }
    const events = [event];
    if (deferAfterCommit(db, ctx.tenantId, () => writeWorkItemBells(ctx, events))) GATHERED.set(db, events);
}

/**
 * The item is now `userId`'s. Nobody, when they assigned it to themselves.
 * `unattended`: a job makes this write as `ctx`'s person, who did nothing now
 * (a repeat's copy, made as the rule's owner).
 */
export function ringAssigned(db: PrismaTx, ctx: RequestContext, workItemId: string, userId: string | null, unattended = false): void {
    if (!userId || (userId === ctx.userId && !unattended && isPersonContext(ctx))) return;
    gather(db, ctx, { kind: 'PM_WORK_ITEM_ASSIGNED', workItemId, userId });
}

/** The item waits on `userId`. Nobody, when they named themselves. Never makes them accountable (ADR 0003 §1). */
export function ringWaitingOn(db: PrismaTx, ctx: RequestContext, workItemId: string, userId: string | null): void {
    if (!userId || userId === ctx.userId) return;
    gather(db, ctx, { kind: 'PM_WORK_ITEM_WAITING_ON', workItemId, userId });
}

/**
 * Something happened to the item its watchers want to hear: a phrase of
 * `watchPhrase` / `dateChangePhrase`, never a comment's or a description's
 * text. `eventId` names an event of its own (a comment); every other change
 * is told apart by the item's version. A title or description edit rings
 * nobody: a bell for every save teaches people to ignore the bell.
 */
export function ringWatchers(db: PrismaTx, ctx: RequestContext, workItemId: string, activity: WatcherActivity, detail: string, eventId?: string): void {
    gather(db, ctx, { kind: 'PM_WORK_ITEM_WATCH_UPDATE', workItemId, activity, detail, ...(eventId ? { eventId } : {}) });
}

async function writeWorkItemBells(ctx: RequestContext, events: readonly WorkItemEvent[]): Promise<void> {
    await runInPmContext(ctx, async (db) => {
        const ids = [...new Set(events.map((e) => e.workItemId))];
        const items = new Map((await WorkItemRepository.listForFanOut(db, ctx, ids)).map((i) => [i.id, i]));
        const watched = [...new Set(events.filter((e) => e.kind === 'PM_WORK_ITEM_WATCH_UPDATE').map((e) => e.workItemId))].filter((id) => items.has(id));
        const watchers = (await WorkItemWatcherRepository.listByWorkItemIds(db, ctx, watched)).filter((w) => w.userId !== ctx.userId);
        const named = events.flatMap((e) => (e.kind === 'PM_WORK_ITEM_WATCH_UPDATE' ? [] : [e.userId]));
        const reachable = await PmMemberRepository.activeUserIds(db, ctx, [...named, ...watchers.map((w) => w.userId)]);
        if (reachable.size === 0) return;

        const slug = await resolveTenantSlugForLinks(db, ctx);
        const day = new Date().toISOString().slice(0, 10);
        const bells: PmBell[] = [];
        for (const e of events) {
            const item = items.get(e.workItemId);
            if (!item) continue;
            const key = formatKey(item.project.keyPrefix, item.number);
            const label = recordLabel(item.title, key);
            const linkUrl = tenantPageLink(slug, `/pm/work-items/${encodeURIComponent(key)}`);
            if (e.kind !== 'PM_WORK_ITEM_WATCH_UPDATE') {
                // Once a day per item and person: assigned away and back is one bell.
                if (reachable.has(e.userId)) bells.push({ kind: e.kind, userId: e.userId, params: { label }, linkUrl, dedupeKey: `${ctx.tenantId}:${e.kind}:${item.id}:${e.userId}:${day}` });
                continue;
            }
            for (const w of watchers) {
                if (w.workItemId !== item.id || !reachable.has(w.userId)) continue;
                bells.push({
                    kind: e.kind,
                    userId: w.userId,
                    params: { label, detail: e.detail },
                    linkUrl,
                    dedupeKey: `${ctx.tenantId}:PM_WORK_ITEM_WATCH:${item.id}:${w.userId}:${e.activity}:${e.eventId ?? `v${item.version}`}`,
                });
            }
        }
        await writePmBells(db, ctx.tenantId, bells);
    });
}

// ─── Intake ───────────────────────────────────────────────────────────────

export interface IntakeBellRequest {
    id: string;
    projectId: string;
    title: string;
}

/**
 * A new request, to each member on the project's notify list who may still
 * read intake, never the person who sent it. For any way a request comes in:
 * the internal form and the public form (A9b) call it as they store one.
 */
export function ringIntakeReceived(db: PrismaTx, ctx: RequestContext, request: IntakeBellRequest, projectKeyPrefix: string): void {
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const notify = (await IntakeRepository.listNotifyMembers(after, ctx, [request.projectId])).map((n) => n.userId).filter((id) => id !== ctx.userId);
            const readers = await PmMemberRepository.activeUserIdsWho(after, ctx, notify, (p) => p.pm_intake.view);
            if (readers.size === 0) return;
            const linkUrl = tenantPageLink(await resolveTenantSlugForLinks(after, ctx), intakePath(request.id));
            await writePmBells(
                after,
                ctx.tenantId,
                [...readers].map((userId) => ({
                    kind: 'PM_INTAKE_REQUEST_RECEIVED' as const,
                    userId,
                    params: { project: projectKeyPrefix, title: request.title },
                    linkUrl,
                    dedupeKey: `${ctx.tenantId}:PM_INTAKE_REQUEST_RECEIVED:${request.id}:${userId}`,
                })),
            );
        }).then(() => undefined),
    );
}

/** Snoozed requests came back, each to whoever snoozed it, while they may still read intake. One bell per wake. */
export function ringIntakeWoken(db: PrismaTx, ctx: RequestContext, woken: ReadonlyArray<IntakeBellRequest & { snoozedByUserId: string | null }>, day: string): void {
    const rung = woken.filter((w): w is IntakeBellRequest & { snoozedByUserId: string } => w.snoozedByUserId !== null);
    if (rung.length === 0) return;
    deferAfterCommit(db, ctx.tenantId, () =>
        runInPmContext(ctx, async (after) => {
            const readers = await PmMemberRepository.activeUserIdsWho(after, ctx, rung.map((w) => w.snoozedByUserId), (p) => p.pm_intake.view);
            if (readers.size === 0) return;
            const projects = new Map((await ProjectRepository.list(after, ctx, resolveProjectVisibility(ctx), { includeArchived: true })).map((p) => [p.id, p.keyPrefix]));
            const slug = await resolveTenantSlugForLinks(after, ctx);
            const bells: PmBell[] = [];
            for (const w of rung) {
                const project = projects.get(w.projectId);
                if (!project || !readers.has(w.snoozedByUserId)) continue;
                bells.push({
                    kind: 'PM_INTAKE_REQUEST_WOKEN',
                    userId: w.snoozedByUserId,
                    params: { project, title: w.title },
                    linkUrl: tenantPageLink(slug, intakePath(w.id)),
                    dedupeKey: `${ctx.tenantId}:PM_INTAKE_REQUEST_WOKEN:${w.id}:${w.snoozedByUserId}:${day}`,
                });
            }
            await writePmBells(after, ctx.tenantId, bells);
        }).then(() => undefined),
    );
}
