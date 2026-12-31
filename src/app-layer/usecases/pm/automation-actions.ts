/**
 * What a rule does (Islestone modules A35b, A35c, A36b, A38e and 6.3d; Islestone's
 * `automation/action-executor.ts`, sub-phases 5.1a and 5.1d, same licensor; its
 * owner decisions 617, 626, 627 and 659 and its map's rules 3, 4 and 7).
 *
 * `runRuleAction` runs one rule's action for one event with the execution's
 * own context (`automation-context.ts`). Every action goes through the usecase
 * a person would call, so field sets, the Done check, versions, audit, change
 * notices, bells and the next automation events apply, and a refusal is that
 * usecase's own code, recorded on the execution. It never throws: a failure
 * is a result.
 *
 *   - Set field: the item's own setters, each on the version the execution
 *     read; a conflict is tried once more on the version it lost to.
 *   - Assign, Add comment: the item's own usecases. A rule's comment mentions
 *     nobody (`writesAsPerson`).
 *   - Notify: the people and lists the rule names and the item's own people, as
 *     they are now, each asked again whether they may read what the event is
 *     about (`sendAutomationNotice`). Then one post to each Slack channel it names
 *     (A38e): where none takes it, the execution fails though people were told.
 *   - Create work item: `createWorkItem`, with the check for this rule's open
 *     item for the same source inside its transaction.
 *   - Add review step: one step after those the item's review has, once a rule and
 *     round (`appendWorkItemReviewStep`). A closed item gets none.
 *   - Call webhook: one delivery to the webhook the rule names, on the webhook
 *     engine, keyed by the execution. It says what the event says, and the item's
 *     names. One Off, on hold or of another project by now fails the execution.
 *   - Hand to an agent (6.3d): the item goes to the agent the rule names, with the
 *     rights of whoever saved the rule last, read again each time
 *     (`handToAgent`). The execution itself holds no key to hand work over.
 *
 * Something the action names that is gone (a state, a label, a member, a
 * project, an agent) answers `hold: 'SETTING_GONE'`, and the engine holds the
 * rule.
 */
import { fromEpochDay, todayIn } from '@/app-layer/domain/pm/schedule/calendar';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { AUTOMATION_AGENT_LIMITS, AutomationCreatedWorkItemRepository, AutomationReviewStepAdditionRepository, AutomationUsageRepository } from '@/app-layer/repositories/pm/AutomationExecutionRepository';
import { DelegateRepository } from '@/app-layer/repositories/pm/DelegateRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { WorkItemWatcherRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { readModuleAgentNames } from '@/app-layer/usecases/module-agents';
import { env } from '@/env';
import type { PrismaTx } from '@/lib/db-context';
import { AppError } from '@/lib/errors/types';
import type { ModuleRunRefusal } from '@/lib/modules/agent-run-types';
import { logger } from '@/lib/observability/logger';
import type {
    AddCommentActionConfig,
    AddReviewStepActionConfig,
    AssignActionConfig,
    AutomationActionConfig,
    CreateWorkItemActionConfig,
    HandToAgentActionConfig,
    NotifyActionConfig,
    SetFieldActionConfig,
    WebhookActionConfig,
} from '@/lib/pm/automation/action-config';
import { ITEM_ACTION_TYPES, NOTICE_WORDS_MAX } from '@/lib/pm/automation/action-config';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { webhookActorOf } from '@/lib/pm/webhooks/payload';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { ringLimitReached, sendAutomationNotice, type AutomationNotice } from './bells';
import { queueChannelPosts, type ChannelPostResult } from './chat-channel';
import { setWorkItemCustomFieldValue } from './custom-field';
import { setWorkItemCycle } from './cycle';
import { askAgentInTx, cleanPrompt, followAsk, type AgentAsked } from './delegate-ask';
import { starterContext } from './delegate-shared';
import { setWorkItemMilestone } from './milestone';
import { isForSeat } from './person-refusal';
import { queueDeliveryToWebhook, type WebhookRefusal } from './webhook-delivery';
import { assignWorkItem, createWorkItem, setWorkItemState, setWorkItemWaitingOn, updateWorkItem } from './work-item';
import { addComment } from './work-item-collab';
import { setWorkItemGoal } from './work-item-goal';
import { addWorkItemLabels, removeWorkItemLabel } from './work-item-labels';
import { appendWorkItemReviewStep } from './work-item-review';

/** What an action did, or why not. `outcome` holds ids and names of fields only. */
export type ActionResult =
    | { status: 'SUCCEEDED'; outcome: Record<string, string | number | boolean | null | readonly string[]> }
    | { status: 'SKIPPED'; code: string; outcome?: Record<string, string> }
    | { status: 'FAILED'; code: string; detail?: string; hold?: 'SETTING_GONE' };

/** The rule and the event an action runs for. */
export interface ActionRun {
    ruleId: string;
    /** The rule's name, which its notice says. */
    ruleName: string;
    /** The project of a project's own rule. */
    ruleProjectId: string | null;
    executionId: string;
    action: AutomationActionConfig;
    /** Whoever saved a rule that hands work to an agent, last: whose rights the agent works with. Null for every other rule. */
    asksAsUserId: string | null;
    /** What the event is about (the source of an item the rule makes when there is no item, and what a notice is about), what it says, and when the change happened: the day a relative date counts from. */
    event: { event: string; entityType: string; entityId: string; projectId: string | null; at: Date; data: Readonly<Record<string, unknown>> };
}

/** The item as an action reads it. */
export interface ItemSnapshot {
    id: string;
    key: string;
    title: string;
    stateName: string;
    version: number;
    projectId: string;
    assigneeId: string | null;
    waitingOnUserId: string | null;
    createdByUserId: string;
    archived: boolean;
}

const HOUR_MS = 3_600_000;
const REASON = /^[A-Z][A-Z_]{1,63}$/;
/** Somebody the rule names only lacks a seat. */
const WITHOUT_SEAT = 'PERSON_WITHOUT_SEAT';

const reasonOf = (err: unknown): string | null => {
    const reason = err instanceof AppError ? (err.details as { reason?: unknown } | undefined)?.reason : null;
    return typeof reason === 'string' && REASON.test(reason) ? reason : null;
};

/**
 * A refusal's code: the usecase's named reason, else one by its status. Of somebody the
 * rule names who only lacks a seat it is that cause (8.1d). Such an execution fails, is
 * recorded, and can be run again; the rule is not put on hold for it at once, since their
 * seat may be back tomorrow, but it is after ten in a row, as for any failure.
 */
export function refusalCode(err: unknown): string {
    if (!(err instanceof AppError)) return 'ACTION_FAILED';
    if (isForSeat(err)) return WITHOUT_SEAT;
    if (err.status === 404) return 'SETTING_GONE';
    const byStatus: Record<number, string> = { 400: 'REFUSED', 403: 'NOT_ALLOWED_FOR_AUTOMATION', 409: 'CONFLICT' };
    return reasonOf(err) ?? byStatus[err.status] ?? 'ACTION_FAILED';
}

/** A refusal as a result: the usecase's own sentence, never an unexpected error's. A 404 is something the rule names that is gone. */
export function refused(err: unknown): Extract<ActionResult, { status: 'FAILED' }> {
    const code = refusalCode(err);
    const detail = err instanceof AppError ? sanitizePlainText(err.message).slice(0, 500) : '';
    return { status: 'FAILED', code, ...(detail ? { detail } : {}), ...(code === 'SETTING_GONE' ? { hold: 'SETTING_GONE' as const } : {}) };
}

/** Read the item an action acts on; `null` when it is gone. */
export async function readItemSnapshot(ctx: RequestContext, itemId: string): Promise<ItemSnapshot | null> {
    return runInPmReadContext(ctx, async (db) => {
        const row = await WorkItemRepository.automationSnapshot(db, ctx, await visibleProjects(ctx, db), itemId);
        if (!row) return null;
        const { number, state, project, ...item } = row;
        return { ...item, key: formatKey(project.keyPrefix, number), stateName: state.name, archived: project.archivedAt !== null };
    });
}

/** The hour the limits of automations count in. */
export const hourOf = (at: Date): Date => new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS);

/** Put the item's key, title and state into a rule's text; without an item they read as nothing. */
export function renderPlaceholders(text: string, item: Pick<ItemSnapshot, 'key' | 'title' | 'stateName'> | null): string {
    const values: Record<string, string> = { key: item?.key ?? '', title: item?.title ?? '', state: item?.stateName ?? '' };
    // One pass, so a title that holds `{state}` is not read as a placeholder.
    return text.replace(/\{(key|title|state)\}/g, (_all, name: string) => values[name]!);
}

/** The day `days` after the event's, in `NOTIFICATIONS_TZ`, as a date. */
export function dayAfterEvent(at: Date, days: number): string {
    return fromEpochDay(todayIn(env.NOTIFICATIONS_TZ, at) + days);
}

/** Does the action act on the event's own item? Creating one, or telling somebody, does not need it. */
export const needsItem = (action: AutomationActionConfig) => ITEM_ACTION_TYPES.has(action.actionType);

/** Run one rule's action. `item` is what the engine read, `null` when the event has none or it is gone. Never throws. */
export async function runRuleAction(ctx: RequestContext, run: ActionRun, item: ItemSnapshot | null): Promise<ActionResult> {
    try {
        if (run.action.actionType === 'NOTIFY') return await notify(ctx, run, run.action.config, item);
        if (run.action.actionType === 'CREATE_WORK_ITEM') return await createItem(ctx, run, run.action.config, item);
        if (run.action.actionType === 'WEBHOOK') return await callWebhook(ctx, run, run.action.config, item);
        if (!item) return { status: 'SKIPPED', code: 'NO_ITEM' };
        if (run.action.actionType === 'ADD_COMMENT') return await comment(ctx, run.action.config, item);
        if (run.action.actionType === 'ADD_REVIEW_STEP') return await addReviewStep(ctx, run.ruleId, run.action.config, item);
        if (run.action.actionType === 'HAND_TO_AGENT') return await handToAgent(ctx, run, run.action.config, item);
        const write = run.action.actionType === 'ASSIGN' ? assignTo(ctx, run.action.config) : setField(ctx, run.action.config, run.event.at);
        return await onItsVersion(ctx, item, write);
    } catch (err) {
        const result = refused(err);
        logger.warn('an automation action was refused', { component: 'pm-automation', ruleId: run.ruleId, actionType: run.action.actionType, code: result.code });
        // A 404 holds the rule when what it names is gone, never when the item itself went meanwhile.
        if (result.hold && item && !(await readItemSnapshot(ctx, item.id))) return { status: 'SKIPPED', code: 'ITEM_GONE' };
        return result;
    }
}

/**
 * What a notice is about: the event's item, its page, or nothing more than the
 * rule's words (an item that is gone, a cycle, a request, a checklist record
 * without an item). It decides where the notice opens and who may be told:
 * whoever reads that kind of record. A checklist's event asks for checklists
 * even when it names an item (Islestone's `readKeyFor`), and for work items as
 * well, since the notice opens the item.
 */
export function noticeAbout(run: Pick<ActionRun, 'event'>, item: Pick<ItemSnapshot, 'id' | 'key' | 'projectId'> | null): AutomationNotice['about'] {
    const { entityType, entityId: id, projectId } = run.event;
    const ofChecklist = entityType === 'ChecklistRecord';
    if (item) {
        const path = `/pm/work-items/${encodeURIComponent(item.key)}`;
        return { what: 'workItem', id: item.id, path, projectId: item.projectId, may: (p) => p.pm_work_items.view && (!ofChecklist || p.pm_checklists.view) };
    }
    if (entityType === 'Page') return { what: 'page', id, path: `/pm/pages/${encodeURIComponent(id)}`, projectId, may: (p) => p.pm_pages.view };
    const may: AutomationNotice['about']['may'] =
        entityType === 'IntakeRequest'
            ? (p) => p.pm_intake.view
            : entityType === 'Cycle'
              ? (p) => p.pm_cycles.view
              : ofChecklist
                ? (p) => p.pm_checklists.view
                : entityType === 'Milestone' || entityType === 'PmAutomationRule'
                  ? (p) => p.pm_projects.view
                  : (p) => p.pm_work_items.view;
    return { what: 'ruleWords', id, path: null, projectId, may };
}

async function notify(ctx: RequestContext, run: ActionRun, config: NotifyActionConfig, item: ItemSnapshot | null): Promise<ActionResult> {
    const words = sanitizePlainText(renderPlaceholders(config.words, item)).trim().slice(0, NOTICE_WORDS_MAX);
    if (!words) return { status: 'SKIPPED', code: 'NOTHING_TO_SAY' };
    const { notified, mailed } = await runInPmContext(ctx, async (db) => {
        const ofItem = item && { ASSIGNEE: item.assigneeId, WAITING_ON: item.waitingOnUserId, CREATOR: item.createdByUserId };
        const watchers = item && config.roles.includes('WATCHERS') ? await WorkItemWatcherRepository.listByWorkItemIds(db, ctx, [item.id]) : [];
        const people = config.roles.flatMap((role) => (role === 'WATCHERS' ? watchers.map((w) => w.userId) : (ofItem?.[role] ?? [])));
        return sendAutomationNotice(db, ctx, {
            rule: run.ruleName,
            executionId: run.executionId,
            words,
            about: noticeAbout(run, item),
            userIds: [...config.userIds, ...people],
            recipientListIds: config.recipientListIds,
        });
    });
    if (config.chatChannelIds.length === 0) return { status: 'SUCCEEDED', outcome: { notified, mailed } };
    return postNotice(ctx, run, config.chatChannelIds, item, { notified, mailed });
}

const POST_REFUSED: Readonly<Record<Exclude<ChannelPostResult, 'queued'>, string>> = {
    CHAT_CHANNEL_GONE: 'The Slack channel this rule posts to was removed.',
    CHAT_CHANNEL_SHARED: 'The Slack channel this rule posts to is shared with another organisation.',
    CHAT_UNAVAILABLE: 'Slack is not connected, so the rule could not post to its channel.',
    CHAT_POST_NOT_QUEUED: 'The post to the Slack channel could not be queued.',
};

/** The notice's posts to Slack (A38e), after its bells: done once one is queued, failed when no channel takes one (its decision 790). */
async function postNotice(ctx: RequestContext, run: ActionRun, channelIds: readonly string[], item: ItemSnapshot | null, told: { notified: number; mailed: number }): Promise<ActionResult> {
    const pageId = !item && run.event.entityType === 'Page' ? run.event.entityId : null;
    const results = await queueChannelPosts(ctx, channelIds, { ruleId: run.ruleId, executionId: run.executionId, workItemId: item?.id ?? null, pageId });
    const posted = channelIds.filter((_id, i) => results[i] === 'queued');
    const refusal = results.find((r) => r !== 'queued');
    if (posted.length > 0 || !refusal) return { status: 'SUCCEEDED', outcome: { ...told, channels: posted } };
    return { status: 'FAILED', code: refusal, detail: POST_REFUSED[refusal] };
}

type ItemWrite = (item: ItemSnapshot) => Promise<ActionResult>;

/** A versioned write on the version read; a conflict is tried once more after reading again. */
async function onItsVersion(ctx: RequestContext, item: ItemSnapshot, write: ItemWrite): Promise<ActionResult> {
    try {
        return await write(item);
    } catch (err) {
        if (reasonOf(err) !== 'VERSION_CONFLICT') throw err;
        const fresh = await readItemSnapshot(ctx, item.id);
        return fresh ? await write(fresh) : { status: 'SKIPPED', code: 'ITEM_GONE' };
    }
}

function setField(ctx: RequestContext, config: SetFieldActionConfig, at: Date): ItemWrite {
    const done = (item: ItemSnapshot, ids: Record<string, string | null | readonly string[]> = {}): ActionResult => ({ status: 'SUCCEEDED', outcome: { workItemId: item.id, field: config.field, ...ids } });
    return async (item) => {
        switch (config.field) {
            case 'state':
                await setWorkItemState(ctx, item.id, { stateId: config.stateId }, item.version);
                return done(item, { stateId: config.stateId });
            case 'priority':
                await updateWorkItem(ctx, item.id, { priority: config.priority }, item.version);
                return done(item);
            case 'startDate':
            case 'dueDate': {
                const { date, offsetDays } = config.value;
                await updateWorkItem(ctx, item.id, { [config.field]: offsetDays === undefined ? (date ?? null) : dayAfterEvent(at, offsetDays) }, item.version);
                return done(item);
            }
            case 'labels':
                await changeLabels(ctx, item.id, config);
                return done(item, { added: config.add, removed: config.remove });
            case 'cycle':
                await setWorkItemCycle(ctx, item.id, { cycleId: config.cycleId }, item.version);
                return done(item, { cycleId: config.cycleId });
            case 'milestone':
                await setWorkItemMilestone(ctx, item.id, { milestoneId: config.milestoneId }, item.version);
                return done(item, { milestoneId: config.milestoneId });
            case 'goal':
                await setWorkItemGoal(ctx, item.id, { goalId: config.goalId }, item.version);
                return done(item, { goalId: config.goalId });
            case 'waitingOn':
                await setWorkItemWaitingOn(ctx, item.id, { userId: config.userId }, item.version);
                return done(item);
            case 'customField':
                await setWorkItemCustomFieldValue(ctx, item.id, config.fieldId, config.value, item.version);
                return done(item, { fieldId: config.fieldId });
        }
    };
}

async function changeLabels(ctx: RequestContext, itemId: string, config: { add: readonly string[]; remove: readonly string[] }): Promise<void> {
    if (config.add.length > 0) await addWorkItemLabels(ctx, itemId, config.add);
    for (const labelId of config.remove) {
        try {
            await removeWorkItemLabel(ctx, itemId, labelId);
        } catch (err) {
            // A label the item does not carry is already as the rule wants it.
            if (!(err instanceof AppError && err.status === 404)) throw err;
        }
    }
}

function assignTo(ctx: RequestContext, { assignee }: AssignActionConfig): ItemWrite {
    return async (item): Promise<ActionResult> => {
        const assigneeId = assignee.kind === 'member' ? assignee.userId : assignee.kind === 'creator' ? item.createdByUserId : null;
        if (assigneeId === item.assigneeId) return { status: 'SUCCEEDED', outcome: { workItemId: item.id, unchanged: true } };
        await assignWorkItem(ctx, item.id, { assigneeId }, item.version);
        return { status: 'SUCCEEDED', outcome: { workItemId: item.id, assigneeId } };
    };
}

async function comment(ctx: RequestContext, config: AddCommentActionConfig, item: ItemSnapshot): Promise<ActionResult> {
    const body = sanitizePlainText(renderPlaceholders(config.body, item)).trim();
    if (!body) return { status: 'SKIPPED', code: 'NOTHING_TO_SAY' };
    const made = await addComment(ctx, item.id, { body });
    return { status: 'SUCCEEDED', outcome: { workItemId: item.id, commentId: made.id } };
}

/** Ends a create whose source already has this rule's open item. */
class OpenItemExists extends Error {
    constructor(readonly workItemId: string) {
        super('an open item exists');
    }
}

async function createItem(ctx: RequestContext, run: ActionRun, config: CreateWorkItemActionConfig, item: ItemSnapshot | null): Promise<ActionResult> {
    const { asSubItem, dueInDays, title: words, ...fields } = config;
    const sourceEntityId = item?.id ?? run.event.entityId;
    const title = words === undefined ? undefined : sanitizePlainText(renderPlaceholders(words, item)).trim().slice(0, 200);
    const copied = item && words?.includes('{title}') ? [item.id] : [];
    if (title === '') return { status: 'SKIPPED', code: 'NOTHING_TO_SAY' };
    try {
        const made = await createWorkItem(
            ctx,
            {
                ...fields,
                ...(title ? { title } : {}),
                ...(dueInDays !== undefined ? { dueDate: dayAfterEvent(run.event.at, dueInDays) } : {}),
                ...(asSubItem && item?.projectId === config.projectId ? { parentId: item.id } : {}),
            },
            {
                before: async (db) => {
                    await AutomationCreatedWorkItemRepository.lockSource(db, ctx, run.ruleId, sourceEntityId);
                    const open = await AutomationCreatedWorkItemRepository.openItemFor(db, ctx, run.ruleId, sourceEntityId);
                    if (open) throw new OpenItemExists(open);
                },
                // It takes the title of an item from outside with it (6.3e2).
                fromOutside: async (db) => (await WorkItemRepository.outsideAmong(db, ctx, copied)).size > 0,
                after: (db, created) => AutomationCreatedWorkItemRepository.record(db, ctx, run.ruleId, sourceEntityId, created.id),
            },
        );
        return { status: 'SUCCEEDED', outcome: { workItemId: made.id, sourceEntityId } };
    } catch (err) {
        if (err instanceof OpenItemExists) return { status: 'SKIPPED', code: 'OPEN_ITEM_EXISTS', outcome: { workItemId: err.workItemId, sourceEntityId } };
        throw err;
    }
}

/** A closed item, and a round that has this rule's step, are nobody's failure. */
async function addReviewStep(ctx: RequestContext, ruleId: string, config: AddReviewStepActionConfig, item: ItemSnapshot): Promise<ActionResult> {
    try {
        const { added, roundId, position } = await appendWorkItemReviewStep(ctx, item.id, config, {
            alreadyAdded: (db, round) => AutomationReviewStepAdditionRepository.exists(db, ctx, ruleId, round),
            record: (db, round) => AutomationReviewStepAdditionRepository.record(db, ctx, ruleId, round, item.id),
        });
        return added ? { status: 'SUCCEEDED', outcome: { workItemId: item.id, roundId, position } } : { status: 'SKIPPED', code: 'STEP_ALREADY_ADDED', outcome: { workItemId: item.id, roundId } };
    } catch (err) {
        if (reasonOf(err) === 'ITEM_CLOSED') return { status: 'SKIPPED', code: 'ITEM_CLOSED' };
        throw err;
    }
}

const WEBHOOK_REFUSED: Readonly<Record<Exclude<WebhookRefusal, 'WEBHOOK_NOT_FOUND'>, string>> = {
    WEBHOOK_OFF: 'The webhook this rule calls is off.',
    WEBHOOK_HELD: 'The webhook this rule calls is on hold.',
    WEBHOOK_OUT_OF_SCOPE: 'The webhook this rule calls belongs to another project.',
    WEBHOOK_OF_WORKSPACE: 'The project is private, and the webhook this rule calls is the whole workspace\'s. Call a webhook of the project.',
};

async function callWebhook(ctx: RequestContext, run: ActionRun, { webhookId }: WebhookActionConfig, item: ItemSnapshot | null): Promise<ActionResult> {
    const { event: eventName, entityType, entityId, projectId, data } = run.event;
    const { executionId } = run;
    const actor = webhookActorOf('AUTOMATION', null, () => false);
    const out = await queueDeliveryToWebhook(ctx, webhookId, projectId, { cause: 'AUTOMATION', eventName, eventKey: executionId, entityType, entityId, executionId, actor, data, workItemId: item?.id });
    if (out.refused === null) return { status: 'SUCCEEDED', outcome: { webhookId, deliveryId: out.deliveryId } };
    if (out.refused === 'WEBHOOK_NOT_FOUND') return { status: 'FAILED', code: 'SETTING_GONE', detail: 'The webhook this rule calls was deleted.', hold: 'SETTING_GONE' };
    return { status: 'FAILED', code: out.refused, detail: WEBHOOK_REFUSED[out.refused] };
}

/** Why an item is left alone, by the code an ask is refused with. Nobody's failure: ten in a row hold no rule. */
const ITEM_LEFT_ALONE: ReadonlySet<string> = new Set(['DELEGATE_AT_WORK', 'DELEGATE_NEEDS_ASSIGNEE', 'DELEGATE_ITEM_CLOSED']);

/** An agent's run that could not start, in the words the execution keeps. The item stays handed over, and its page says the same. */
const RUN_REFUSED: Readonly<Record<Exclude<ModuleRunRefusal, 'BUSY'>, string>> = {
    NOT_ALLOWED: 'The person whose rights the agent works with may not start agent runs.',
    NOT_RUNNABLE: 'The agent is stopped or not active, has no approved version that a work item may start, or what it proposes is paused here because people refused most of it.',
    TEXT_REFUSED: "The workspace's AI safety check held back what the rule asks the agent.",
    BUDGET: "The workspace's agent budget for this month is used up.",
    AGENT_BUDGET: "The agent's own token budget for this month has no room for another run: it is used up, or held by runs that are still open.",
    GROUP_BUDGET: "The project's token budget for agents has no room for another run this month: it is used up, or held by runs that are still open.",
    MODULE_ALLOWANCE: 'The AI that the plan includes is used up for this month. Runs start again on the first day of next month (UTC).',
    OTHER: 'Something went wrong while the run was started.',
};

/**
 * Hand the item to the agent the rule names, with the rights of the person the
 * rule asks as, as they are now (6.3d). Nobody watches a rule, so each of these is
 * told apart:
 *
 *   - that person left, or may no longer hand work to agents: it fails and the
 *     rule is held at once, since only a person who saves it again can mend it;
 *   - they do not see this item: it is left alone, and the rule goes on;
 *   - an agent is at work on it, nobody is assigned to it, or it is closed: left
 *     alone too;
 *   - the rule or the workspace has handed over as many this hour as rules may: it is
 *     left alone, and those who manage rules are told once (`AUTOMATION_AGENT_LIMITS`);
 *   - the agent cannot take work now: it fails, and the rule goes on. An agent that
 *     is stopped comes back by itself, and a rule held for it would stay off after
 *     that; ten failures in a row hold it. Only an agent that is no longer
 *     registered holds it at once;
 *   - the item was handed over and the agent's run was refused: it fails, with why,
 *     though something was done, as a notice no channel takes does.
 *
 * It starts one session at most. The session and its run's request are written in
 * one transaction, an execution is never begun twice, and what a crash leaves
 * after that commit the job starts, by the same request.
 */
async function handToAgent(ctx: RequestContext, run: ActionRun, config: HandToAgentActionConfig, item: ItemSnapshot): Promise<ActionResult> {
    const text = cleanPrompt(config.text);
    if (!text) return { status: 'SKIPPED', code: 'NOTHING_TO_SAY' };
    const asker = run.asksAsUserId ? await starterContext(ctx.tenantId, run.asksAsUserId) : null;
    if (!asker) {
        const asks = run.asksAsUserId;
        if (asks && (await runInPmReadContext(ctx, (db) => PmMemberRepository.lackOnlyASeat(db, ctx, [asks]))).size > 0) {
            return { status: 'FAILED', code: WITHOUT_SEAT, detail: 'The person whose rights the agent works with has no seat in Islestone.' };
        }
        return { status: 'FAILED', code: 'DELEGATE_ASKER_GONE', detail: 'The person whose rights the agent works with left the workspace or may no longer hand work to agents.', hold: 'SETTING_GONE' };
    }
    let asked: AgentAsked | 'AT_LIMIT' | null;
    try {
        asked = await runInPmContext(ctx, async (db) => {
            if (!(await WorkItemRepository.findVisible(db, asker, await visibleProjects(asker, db), item.id))) return null;
            await WorkItemRepository.lockForWrite(db, ctx, [item.id]);
            // In the transaction that hands it over, so an item that is left alone takes no place.
            if (!(await takeAgentPlace(db, ctx, run))) return 'AT_LIMIT';
            return askAgentInTx(db, ctx, await visibleProjects(ctx, db), item.id, { agentId: config.agentId, text, invocation: 'AUTOMATION', asUserId: asker.userId, ruleId: run.ruleId });
        });
    } catch (err) {
        const reason = reasonOf(err);
        if (reason && ITEM_LEFT_ALONE.has(reason)) return { status: 'SKIPPED', code: reason };
        if (reason === 'DELEGATE_NOT_AVAILABLE' && !(await isRegistered(ctx, config.agentId))) {
            return { status: 'FAILED', code: 'SETTING_GONE', detail: 'The agent this rule hands work to is no longer registered.', hold: 'SETTING_GONE' };
        }
        throw err;
    }
    if (!asked) return { status: 'SKIPPED', code: 'DELEGATE_ITEM_NOT_SEEN' };
    if (asked === 'AT_LIMIT') return { status: 'SKIPPED', code: 'AGENT_LIMIT_REACHED' };
    await followAsk(ctx, asked);
    return handedOver(ctx, item, config.agentId, asked.sessionId);
}

/** Count one more item handed to an agent this hour, or tell those who manage rules that there may be no more. */
async function takeAgentPlace(db: PrismaTx, ctx: RequestContext, { ruleId: id, ruleName: name, ruleProjectId: projectId }: ActionRun): Promise<boolean> {
    const at = new Date();
    const hourStart = hourOf(at);
    const refusedBy = await AutomationUsageRepository.count(db, ctx, 'agents', id, hourStart, AUTOMATION_AGENT_LIMITS);
    if (!refusedBy) return true;
    if (await AutomationUsageRepository.claimLimitBell(db, ctx, 'agents', refusedBy, id, hourStart, at)) {
        const [rule, limit] = refusedBy === 'rule' ? [{ id, name, projectId }, AUTOMATION_AGENT_LIMITS.ruleHourlyLimit] : [null, AUTOMATION_AGENT_LIMITS.workspaceHourlyLimit];
        ringLimitReached(db, ctx, rule, hourStart, { limit });
    }
    return false;
}

const isRegistered = async (ctx: RequestContext, agentId: string): Promise<boolean> => runInPmReadContext(ctx, async (db) => (await readModuleAgentNames(db, ctx, [agentId])).has(agentId));

/** What became of an item handed over: read again, since the start of an agent's run answers to its session. */
async function handedOver(ctx: RequestContext, item: ItemSnapshot, agentId: string, sessionId: string): Promise<ActionResult> {
    const session = await runInPmReadContext(ctx, (db) => DelegateRepository.byId(db, ctx, sessionId));
    if (session?.endReason === 'NOT_STARTED') {
        const why = RUN_REFUSED[session.startRefusal as keyof typeof RUN_REFUSED] ?? RUN_REFUSED.OTHER;
        return { status: 'FAILED', code: 'DELEGATE_NOT_STARTED', detail: `The item was handed over, but the agent could not start. ${why}` };
    }
    const waitsForPlace = session?.endedAt === null && session.startRefusal === 'BUSY';
    return { status: 'SUCCEEDED', outcome: { workItemId: item.id, agentId, delegateSessionId: sessionId, ...(waitsForPlace ? { waitsForPlace } : {}) } };
}
