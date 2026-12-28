/**
 * Create a work item from Slack (Islestone module A38c; Islestone's
 * `chat-slack.ts`, sub-phase 5.4a, same licensor; its ADR 0022 and owner
 * decisions 706, 707 and 783).
 *
 *   - "Create work item" on a message's menu, and `/islestone new <title>`, open
 *     one form: the projects the member may create in, the types, a title and a
 *     description. From a message, the title is its first line and the
 *     description its text, with people by their display names; the person may
 *     change both.
 *   - The submit creates the item as the member, by the create every other form
 *     uses, so each of its rules holds; the text mentions nobody, being the
 *     message's rather than the person's own. For somebody who may edit work
 *     items the message's address becomes a link of the item, in the same
 *     transaction. A refusal is said beside the field it is about.
 *   - A create waits at most a second and a half for its turn in the project,
 *     then says so: Slack drops an answer after three seconds, and an item made
 *     after that would be made twice.
 *   - Nothing is posted in the channel. Whoever has not linked an account is
 *     asked to, privately.
 *
 * Every act is audited as the member's with `via: 'slack'`, and a refusal too.
 * Nothing a payload carries reaches a log line but ids and codes.
 */
import { resolveMemberContextWithReason } from '@/app-layer/context-system';
import { openSlackView, slackDisplayNames, slackPermalink } from '@/app-layer/integrations/providers/pm-chat/slack';
import { answerInSlack } from '@/app-layer/integrations/providers/pm-chat/response-url';
import { appLink } from '@/app-layer/notifications/app-link';
import { assertCanCreateWorkItem, mayEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { ChatRepository } from '@/app-layer/repositories/pm/ChatRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runWithoutRls } from '@/lib/db/rls-middleware';
import { AppError } from '@/lib/errors/types';
import type { WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import { logger } from '@/lib/observability/logger';
import { channelAnswer, CREATE_FORM_ID, CREATE_SHORTCUT_ID, createForm, createdView, FORM, FORM_TITLE_MAX, optionList, privateAnswer, type FormChoice, type FormField } from '@/lib/pm/chat/slack/blocks';
import { slashIntent, type MessageShortcut, type OptionsLoad, type SlashCommand, type ViewSubmission } from '@/lib/pm/chat/slack/interactions';
import { firstLineOf, mentionedSlackUserIds, slackTextToPlain } from '@/lib/pm/chat/slack/text';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { readableModulesOf, readModuleAccess } from '@/lib/server/module-grants.server';

import { chatWords, linkPrompt, markActed, stopWhereTokenGone, type ActorPlace } from './chat-actor';
import { addChannelFromSlack, removeChannelFromSlack } from './chat-channel';
import { FIELD_HIDDEN, FIELD_SET_UNMET } from './field-set';
import { assertPm } from './policy';
import { inProjectSequenceQueue } from './project-sequence-queue';
import { createWorkItemInTx, type CreatedWorkItemDto } from './work-item';
import { linkNewItemInTx } from './work-item-collab';

/** How long a create waits for its turn in the project before it answers "busy". */
export const CHAT_CREATE_WAIT_MS = 1500;
/** People's names are read within this before the form opens: Slack honours its trigger for three seconds. */
const NAMES_DEADLINE_MS = 800;

// ─── Who acts ─────────────────────────────────────────────────────────────

/**
 * The Slack team of a verified request names the workspace, and the Slack user
 * the member who linked their account there; both are read on every act, under
 * one named bypass, ids alone. The act then runs as that member, with the role
 * and the keys they hold now, and everything it writes says `via: 'slack'` with
 * the connection and the link. A Slack user nobody linked is nobody: they are
 * asked to link, and nothing else happens. A team nobody connected, one being
 * disconnected and a workspace without the module are one answer. Where the module
 * may only be read for now (8.1b) that is said, whoever asks, and nothing is done.
 */
type SlackActor =
    | { kind: 'unknown'; t: WorkspaceTranslator }
    | ({ kind: 'read_only' } & ActorPlace)
    | ({ kind: 'not_linked' } & ActorPlace)
    | ({ kind: 'not_active' } & ActorPlace)
    | ({ kind: 'member'; ctx: RequestContext; identityId: string } & ActorPlace);

async function resolveSlackActor(teamId: string, slackUserId: string, job: string): Promise<SlackActor> {
    const row = await runWithoutRls({ reason: 'webhook-ingest' }, (db) => ChatRepository.slackActorOf(db, teamId, slackUserId));
    const access = row && row.state === 'CONNECTED' && !row.tenant.deletedAt ? await readModuleAccess(row.tenant) : null;
    if (!row || !access || !readableModulesOf(access).includes('PM')) return { kind: 'unknown', t: await chatWords(null) };
    const place: ActorPlace = { connectionId: row.id, tenantId: row.tenantId, tenantSlug: row.tenant.slug, t: await chatWords(row.tenant.defaultLocale) };
    if (!access.full.includes('PM')) return { kind: 'read_only', ...place };
    const link = row.identities.at(0);
    if (!link) return { kind: 'not_linked', ...place };
    const member = await resolveMemberContextWithReason({ tenantId: row.tenantId, userId: link.userId, job, discriminator: link.id });
    if (!member.ok) return { kind: 'not_active', ...place };
    return { kind: 'member', ...place, identityId: link.id, ctx: { ...member.ctx, pmVia: { via: 'slack', chatConnectionId: row.id, chatIdentityId: link.id } } };
}

type Member = Extract<SlackActor, { kind: 'member' }>;

/** Whether the member creates work items and sees projects; a refusal is audited, with `via`. */
async function mayCreate(ctx: RequestContext): Promise<boolean> {
    try {
        await assertCanCreateWorkItem(ctx);
        await assertPm(ctx, ['pm_projects', 'view'], 'Project');
        return true;
    } catch (err) {
        if (err instanceof AppError) return false;
        throw err;
    }
}

// ─── The form ─────────────────────────────────────────────────────────────

/** Where the form came from: carried by Slack and returned with the submit, never stored. */
interface FormOrigin {
    connectionId: string;
    message?: { channel: string; ts: string };
}

const encodeOrigin = ({ connectionId, message }: FormOrigin): string => JSON.stringify({ c: connectionId, ...(message ? { ch: message.channel, ts: message.ts } : {}) });

function decodeOrigin(raw: string | undefined): FormOrigin | null {
    try {
        const { c, ch, ts } = JSON.parse(raw ?? '') as { c?: unknown; ch?: unknown; ts?: unknown };
        if (typeof c !== 'string') return null;
        const fromMessage = typeof ch === 'string' && /^[CDG][A-Z0-9]{2,30}$/.test(ch) && typeof ts === 'string' && /^[0-9]{1,12}\.[0-9]{1,8}$/.test(ts);
        return { connectionId: c, ...(fromMessage ? { message: { channel: ch, ts } } : {}) };
    } catch {
        return null;
    }
}

async function choicesInTx(db: PrismaTx, ctx: RequestContext): Promise<FormChoice[]> {
    return (await ProjectRepository.list(db, ctx, await visibleProjects(ctx, db))).map((p) => ({ id: p.id, label: `${p.keyPrefix} · ${p.name}` }));
}

/** The bot's token, and what the form offers, in one read. */
const formRead = (actor: Member) =>
    runInPmReadContext(actor.ctx, async (db) => ({
        token: await ChatRepository.connectedTokenOf(db, actor.ctx, actor.connectionId),
        projects: await choicesInTx(db, actor.ctx),
        types: (await WorkItemTypeRepository.list(db, actor.ctx)).map((type): FormChoice => ({ id: type.id, label: type.name })),
    }));

type OpenOutcome = 'opened' | 'projectsNone' | 'failed';

/** Open the form for a member who may create; `words` reads what fills it, once the token is known. */
async function openForm(actor: Member, triggerId: string, message: FormOrigin['message'], words: (token: string) => Promise<{ title: string; description: string }>): Promise<OpenOutcome> {
    const asOf = new Date();
    const { token, projects, types } = await formRead(actor);
    if (!token) return 'failed';
    if (projects.length === 0 || types.length === 0) return 'projectsNone';
    const { title, description } = await words(token);
    const metadata = encodeOrigin({ connectionId: actor.connectionId, message });
    try {
        await openSlackView(token, triggerId, createForm(actor.t, { projects, types, title, description, linksBack: message !== undefined && mayEditWorkItems(actor.ctx), metadata }));
    } catch (err) {
        await stopWhereTokenGone(err, { tenantId: actor.tenantId, connectionId: actor.connectionId, asOf });
        logger.warn('a slack form could not be opened', { component: 'pm-chat', tenantId: actor.tenantId, connectionId: actor.connectionId, error: err instanceof Error ? err.name : 'unknown' });
        return 'failed';
    }
    await markActed(actor.ctx, actor.connectionId, actor.identityId);
    return 'opened';
}

/** "Create work item" on a message's menu. Slack is answered with nothing; words go to the person through `response_url`. */
export async function openCreateFromMessage(payload: MessageShortcut): Promise<void> {
    if (payload.callback_id !== CREATE_SHORTCUT_ID) return;
    const actor = await resolveSlackActor(payload.team.id, payload.user.id, 'pm-chat-create');
    if (actor.kind === 'unknown') return;
    const say = (message: { text: string }) => answerInSlack(payload.response_url, message);
    if (actor.kind === 'read_only') return void (await say(privateAnswer(actor.t('answers.readOnly'))));
    if (actor.kind === 'not_linked') return void (await say(linkPrompt(actor)));
    if (actor.kind === 'not_active') return void (await say(privateAnswer(actor.t('answers.notActive'))));
    if (!(await mayCreate(actor.ctx))) return void (await say(privateAnswer(actor.t('answers.notAllowed'))));
    const text = payload.message.text ?? '';
    const outcome = await openForm(actor, payload.trigger_id, { channel: payload.channel.id, ts: payload.message.ts }, async (token) => {
        const names = await slackDisplayNames(token, mentionedSlackUserIds(text), NAMES_DEADLINE_MS);
        const description = slackTextToPlain(text, names, actor.t('answers.unknownPerson'));
        return { title: firstLineOf(description, FORM_TITLE_MAX), description };
    });
    if (outcome !== 'opened') await say(privateAnswer(actor.t(`answers.${outcome}`)));
}

/** `/islestone channel add` and `remove` (A38e): the channel is told, the person alone when nothing changed. */
async function answerChannelCommand(actor: Member, word: 'channelAdd' | 'channelRemove', channel: string): Promise<Record<string, unknown>> {
    const { ctx, connectionId, tenantId, t } = actor;
    const asOf = new Date();
    try {
        const outcome = await (word === 'channelAdd' ? addChannelFromSlack : removeChannelFromSlack)({ ctx, connectionId, channel });
        if (outcome !== 'channelAdded' && outcome !== 'channelRemoved') return privateAnswer(t(`answers.${outcome}`));
        await markActed(ctx, connectionId, actor.identityId);
        return channelAnswer(t(`answers.${outcome}`));
    } catch (err) {
        if (err instanceof AppError) return privateAnswer(t('answers.channelNotAllowed'));
        await stopWhereTokenGone(err, { tenantId, connectionId, asOf });
        logger.warn('a slack channel could not be changed', { component: 'pm-chat', tenantId, connectionId, error: err instanceof Error ? err.name : 'unknown' });
        return privateAnswer(t('answers.failed'));
    }
}

/** `/islestone`: `new <title>` opens the form, `link` says where to link an account, `channel add` and `remove` change where rules post, anything else is help. Null: nothing to say. */
export async function answerSlashCommand(command: SlashCommand): Promise<Record<string, unknown> | null> {
    const actor = await resolveSlackActor(command.team_id, command.user_id, 'pm-chat-command');
    if (actor.kind === 'unknown') return privateAnswer(actor.t('answers.notConnected'));
    if (actor.kind === 'read_only') return privateAnswer(actor.t('answers.readOnly'));
    const intent = slashIntent(command.text);
    if (intent.word === 'help') return privateAnswer(actor.t('answers.help'));
    if (intent.word === 'link' || actor.kind === 'not_linked') return linkPrompt(actor);
    if (actor.kind === 'not_active') return privateAnswer(actor.t('answers.notActive'));
    if (intent.word !== 'new') return answerChannelCommand(actor, intent.word, command.channel_id);
    if (!(await mayCreate(actor.ctx))) return privateAnswer(actor.t('answers.notAllowed'));
    const outcome = await openForm(actor, command.trigger_id, undefined, async () => ({ title: intent.title, description: '' }));
    return outcome === 'opened' ? null : privateAnswer(actor.t(`answers.${outcome}`));
}

/** The form's project choices past the first hundred: the member's projects whose name or key holds the typed text. */
export async function loadProjectChoices(payload: OptionsLoad): Promise<{ options: unknown[] }> {
    if (payload.action_id !== FORM.project) return { options: [] };
    const actor = await resolveSlackActor(payload.team.id, payload.user.id, 'pm-chat-options');
    if (actor.kind !== 'member' || !(await mayCreate(actor.ctx))) return { options: [] };
    const typed = payload.value.trim().toLowerCase();
    const projects = await runInPmReadContext(actor.ctx, (db) => choicesInTx(db, actor.ctx));
    return optionList(projects.filter((p) => p.label.toLowerCase().includes(typed)));
}

// ─── The submit ───────────────────────────────────────────────────────────

/** Slack's answers to a submit: words beside a field, another view, or nothing (the form closes). */
export type SubmitAnswer = { response_action: 'errors'; errors: Record<string, string> } | { response_action: 'update'; view: Record<string, unknown> } | null;

/** `fn` at its turn in the project's creates, or `busy` when that does not come within `waitMs`: then `fn` never runs. */
export async function createWithin<T>(tenantId: string, projectId: string, waitMs: number, fn: () => Promise<T>): Promise<T | 'busy'> {
    let turn: 'waiting' | 'running' | 'missed' = 'waiting';
    const work = inProjectSequenceQueue(tenantId, projectId, async () => {
        if (turn === 'missed') return 'busy' as const;
        turn = 'running';
        return fn();
    });
    const timer = new Promise<'busy'>((resolve) => {
        setTimeout(() => {
            if (turn !== 'waiting') return;
            turn = 'missed';
            resolve('busy');
        }, waitMs).unref();
    });
    return Promise.race([work, timer]);
}

/** Why the create refused, and beside which field it is said. Nothing else of the error leaves. */
function refusalOf(err: unknown): [FormField, string] {
    if (!(err instanceof AppError)) return ['project', 'failed'];
    const reason = (err.details as { reason?: unknown } | undefined)?.reason;
    if (reason === FIELD_SET_UNMET) return ['type', 'fieldsMissing'];
    if (reason === FIELD_HIDDEN) return ['description', 'descriptionHidden'];
    if (reason === 'PROJECT_ARCHIVED') return ['project', 'projectArchived'];
    if (err.status === 404) return ['project', 'projectGone'];
    if (err.status === 403) return ['project', 'notAllowed'];
    return err.status === 400 ? ['title', 'invalid'] : ['project', 'failed'];
}

/** The item, and the message's link where the member may add one, in one transaction. A message is somebody else's words, who may be of another company or a program (6.3e2). */
const createInTurn = (actor: Member, input: { projectId: string; typeId: string; title: string; description: string }, permalink: string | null, fromMessage: boolean): Promise<CreatedWorkItemDto | 'busy'> =>
    createWithin(actor.tenantId, input.projectId, CHAT_CREATE_WAIT_MS, () =>
        runInPmContext(actor.ctx, async (db) => {
            const item = await createWorkItemInTx(db, actor.ctx, { ...input, description: input.description.trim() ? input.description : undefined }, { fromOutside: fromMessage });
            if (permalink) await linkNewItemInTx(db, actor.ctx, item, permalink);
            return item;
        }),
    );

/** The message's address, for a member who may add links. Read before the transaction; without it the item has no link. */
async function permalinkOf(actor: Member, message: FormOrigin['message']): Promise<string | null> {
    if (!message || !mayEditWorkItems(actor.ctx)) return null;
    const asOf = new Date();
    try {
        const token = await runInPmReadContext(actor.ctx, (db) => ChatRepository.connectedTokenOf(db, actor.ctx, actor.connectionId));
        return token ? await slackPermalink(token, message.channel, message.ts) : null;
    } catch (err) {
        await stopWhereTokenGone(err, { tenantId: actor.tenantId, connectionId: actor.connectionId, asOf });
        return null;
    }
}

export async function submitCreateForm(payload: ViewSubmission): Promise<SubmitAnswer> {
    if (payload.view.callback_id !== CREATE_FORM_ID) return null;
    const actor = await resolveSlackActor(payload.team.id, payload.user.id, 'pm-chat-create');
    const refuse = (field: FormField, words: string, t: WorkspaceTranslator = actor.t): SubmitAnswer => ({ response_action: 'errors', errors: { [FORM[field]]: t(`answers.${words}`) } });
    const origin = decodeOrigin(payload.view.private_metadata);
    if (actor.kind === 'unknown' || !origin || origin.connectionId !== actor.connectionId) return refuse('project', 'failed');
    // Slack keeps the form open with what was typed, so nothing of it is lost.
    if (actor.kind !== 'member') return refuse('project', { read_only: 'readOnly', not_linked: 'linkPrompt', not_active: 'notActive' }[actor.kind]);
    if (!(await mayCreate(actor.ctx))) return refuse('project', 'notAllowed');

    const given = (field: FormField) => payload.view.state.values[FORM[field]]?.[FORM[field]];
    const projectId = given('project')?.selected_option?.value;
    const typeId = given('type')?.selected_option?.value;
    const title = given('title')?.value?.trim() ?? '';
    if (!projectId) return refuse('project', 'chooseProject');
    if (!typeId) return refuse('type', 'chooseType');
    if (!title) return refuse('title', 'titleNeeded');

    let created: CreatedWorkItemDto | 'busy';
    try {
        created = await createInTurn(actor, { projectId, typeId, title, description: given('description')?.value ?? '' }, await permalinkOf(actor, origin.message), origin.message !== undefined);
    } catch (err) {
        const [field, words] = refusalOf(err);
        logger.warn('a slack create was refused', { component: 'pm-chat', tenantId: actor.tenantId, connectionId: actor.connectionId, reason: words });
        return refuse(field, words);
    }
    if (created === 'busy') return refuse('project', 'busy');
    await markActed(actor.ctx, actor.connectionId, actor.identityId);
    logger.info('slack work item created', { component: 'pm-chat', tenantId: actor.tenantId, connectionId: actor.connectionId, workItemId: created.id });
    const url = appLink(`/t/${actor.tenantSlug}/pm/work-items/${created.key}`);
    return { response_action: 'update', view: createdView(actor.t, { key: created.key, title: created.title, url }) };
}
