/**
 * Recording an automation event (Islestone module A35a; Islestone's
 * `automation/index.ts`, `emit-item.ts` and `automation-bus.ts`, sub-phase
 * 5.1a, same licensor; its ADR 0019 and owner decisions 616, 618 and 621).
 *
 * A usecase says, inside the transaction of a change, what happened: one call
 * beside the change's audit entry. What one transaction says is gathered and
 * written to the module's outbox (`pm."AutomationEvent"`) in one statement at
 * its end, so a change and its event commit together or not at all, and only
 * where a rule or a webhook that is On listens: a workspace with neither
 * writes nothing.
 * Islestone handed the event to its queue after the commit, so one lost
 * between the two was lost; here the row is there to find.
 *
 * The recorder stamps what a usecase must not choose: the workspace, the
 * actor and its kind, and, when a rule's own execution makes the change, the
 * cascade it belongs to (decision 621). An agent's change that nobody approved
 * (6.3e) names the agent beside the person as `viaAgentId`, for a webhook to say.
 * Payloads hold ids, enum values, field names and counts only.
 *
 * Every change with an event records it: `tests/guards/pm-automation-events.test.ts`
 * reads the audit entries.
 */
import { AutomationEventRepository, type NewAutomationEvent } from '@/app-layer/repositories/pm/AutomationEventRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AUTOMATION_EVENTS, type RuleScopedAutomationEventName } from '@/lib/pm/automation/events';
import type { AutomationEventDataMap, AutomationEventInput, ChecklistRecordEventBase, ChecklistRecordEventName, PageEventName, WorkItemEventBase, WorkItemEventName } from '@/lib/pm/automation/event-contracts';
import { deferAfterCommit, deferBeforeCommit } from '@/lib/pm/live/collector';

import { enqueueAutomationEvents } from './automation-enqueue';

/** What each open transaction has said so far, by its client. */
const GATHERED = new WeakMap<object, NewAutomationEvent[]>();

/** The transactions that say nothing ({@link sayNothing}). */
const SILENT = new WeakSet<object>();

/**
 * What this transaction does is nobody's news: no rule acts on it and no webhook
 * tells another system of it. For the making of the sample project (8.2), whose
 * items are examples, not work that arrived.
 */
export function sayNothing(db: PrismaTx): void {
    SILENT.add(db);
}

function gather(db: PrismaTx, ctx: RequestContext, event: NewAutomationEvent): void {
    if (SILENT.has(db)) return;
    const known = GATHERED.get(db);
    if (known) {
        known.push(event);
        return;
    }
    const events = [event];
    deferBeforeCommit(db, ctx.tenantId, async () => {
        GATHERED.delete(db);
        const written = await AutomationEventRepository.insertHeard(db, ctx, events);
        if (written.length > 0) deferAfterCommit(db, ctx.tenantId, async () => void (await enqueueAutomationEvents(ctx.tenantId, written)));
    });
    GATHERED.set(db, events);
}

function stamped(ctx: RequestContext, input: Omit<AutomationEventInput, 'stableKey'> & { stableKey: string | null }): NewAutomationEvent {
    const data = input.data as unknown as Record<string, unknown> & { projectId: string | null };
    return {
        event: input.event,
        entityType: AUTOMATION_EVENTS[input.event].entityType,
        entityId: input.entityId,
        projectId: data.projectId,
        stableKey: input.stableKey,
        actorUserId: ctx.userId || null,
        actorType: ctx.actorType ?? 'USER',
        data: ctx.pmVia?.via === 'agent-automatic' ? { ...data, viaAgentId: ctx.pmVia.agentId } : data,
        rootExecutionId: ctx.pmAutomation?.rootExecutionId ?? null,
        sourceExecutionId: ctx.pmAutomation?.executionId ?? null,
        depth: ctx.pmAutomation ? ctx.pmAutomation.depth + 1 : 0,
    };
}

/** Record one event of the change being made in `db`. */
export function recordAutomationEvent(db: PrismaTx, ctx: RequestContext, input: AutomationEventInput): void {
    gather(db, ctx, stamped(ctx, input));
}

/** The item an event names: where it is now. */
export interface AutomationItemRef {
    id: string;
    projectId: string;
    teamId: string;
}

/**
 * Record a work item's event. Its key is the item and the version the
 * transaction leaves it at, so each write is one event; a write that does not
 * raise the version (a delete, a restore, a relation) names a key of its own.
 */
export function recordWorkItemEvent<E extends WorkItemEventName>(
    db: PrismaTx,
    ctx: RequestContext,
    event: E,
    item: AutomationItemRef,
    extra: Omit<AutomationEventDataMap[E], keyof WorkItemEventBase>,
    stableKey: string | null = null,
): void {
    // `version` is the statement's to add.
    const data = { projectId: item.projectId, teamId: item.teamId, ...extra } as unknown;
    gather(db, ctx, stamped(ctx, { event, entityId: item.id, stableKey, data } as Omit<AutomationEventInput, 'stableKey'> & { stableKey: string | null }));
}

/** Record a checklist record's event (A33): the record is the entity. Ids, keys, numbers and values only. */
export function recordChecklistEvent<E extends ChecklistRecordEventName>(
    db: PrismaTx,
    ctx: RequestContext,
    event: E,
    record: { id: string; projectId: string; checklistId: string; workItemId: string | null },
    stableKey: string,
    extra: Omit<AutomationEventDataMap[E], keyof ChecklistRecordEventBase>,
): void {
    const data = { projectId: record.projectId, checklistId: record.checklistId, workItemId: record.workItemId, ...extra } as unknown;
    gather(db, ctx, stamped(ctx, { event, entityId: record.id, stableKey, data } as AutomationEventInput));
}

/** Record a page's event; the page is the entity, and `projectId` is `null` for a workspace page. */
export function recordPageEvent<E extends PageEventName>(
    db: PrismaTx,
    ctx: RequestContext,
    event: E,
    page: { id: string; projectId: string | null; kind: 'TEXT' | 'CANVAS' },
    stableKey: string,
    extra: Omit<AutomationEventDataMap[E], 'projectId' | 'kind'>,
): void {
    const data = { projectId: page.projectId, kind: page.kind, ...extra } as unknown;
    gather(db, ctx, stamped(ctx, { event, entityId: page.id, stableKey, data } as AutomationEventInput));
}

/**
 * Record that a rule's date came or its own time did (A36a): for that rule
 * alone, to be handled at once, or at `dueAt` when a sweep found more than an
 * hour's worth.
 */
export function recordRuleEvent(db: PrismaTx, sys: RequestContext, ruleId: string, input: Extract<AutomationEventInput, { event: RuleScopedAutomationEventName }>, dueAt: Date | null): void {
    gather(db, sys, { ...stamped(sys, input), targetRuleId: ruleId, dueAt });
}

/**
 * Record one `PAGE_EDITED` per person a store of the page's content is audited
 * for (Islestone's decision 634): one per person and page in ten minutes, on
 * the audit entry's own window. A person who no longer resolves is named by
 * id in the system user's event, as in its entry. A deleted page's last store
 * is no event.
 */
export async function recordPageEdited(
    db: PrismaTx,
    sys: RequestContext,
    pageId: string,
    editors: ReadonlyArray<{ userId: string; ctx: RequestContext | null }>,
    at: Date,
): Promise<void> {
    if (editors.length === 0) return;
    const page = await PageRepository.getAny(db, sys, pageId);
    if (!page || page.deletedAt) return;
    for (const editor of editors) {
        recordPageEvent(db, editor.ctx ?? sys, 'PAGE_EDITED', page, `${page.id}:edited:${editor.userId}:${at.toISOString()}`, { editorUserId: editor.userId });
    }
}
