/**
 * An agent asked by a comment on a work item (Islestone module 6.3d), against a
 * real database as `app_user`. The Platform's engine is stood in for at the seam
 * the module calls it through, as `pm-delegate-runs.test.ts` does.
 *
 *   - naming an agent in a new comment hands it the item, and what it is told is
 *     the comment as a person reads it, whom it mentions by name; an item nobody
 *     is assigned to becomes the author's; one that runs here starts after the
 *     commit, under the author;
 *   - named again while it works, the agent gets the comment as a further word;
 *   - a comment whose agent cannot be asked is not written: several agents, an
 *     author who may not hand work over, another agent at work, a closed item, too
 *     long a text, an agent that cannot take work;
 *   - only a person's own hand asks. A key's, an email's, an approved proposal's
 *     and a job's comment, an edit, a description, a template and a page's comment
 *     keep their words, leave the agent out and ask nobody;
 *   - who reads the comment learns from the server which agent it asked; an edit
 *     keeps that one alone, and a deleted comment changes nothing in the session;
 *   - of two comments at once one follows the other, and a comment, with files or
 *     without, and an agent that writes back meanwhile never wait for each other;
 *   - one act rings a person once.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import type { ModuleRunRequest, ModuleRunStart } from '@/lib/modules/agent-run-types';

/** The Platform's end of the seam: what it was asked to run, and the agents that run here. */
const platform = { asked: [] as ModuleRunRequest[], here: [] as string[] };
jest.mock('@/app-layer/usecases/module-agent-runs', () => ({
    startModuleAgentRun: async (_ctx: unknown, request: ModuleRunRequest): Promise<ModuleRunStart> => {
        platform.asked.push(request);
        return { started: true, runId: `run-of-${request.id}` };
    },
    stopModuleAgentRuns: async () => undefined,
    readModuleAgentRuns: async () => new Map(),
    readModuleSubjectRunTokens: async () => new Map(),
}));
jest.mock('@/app-layer/usecases/module-agents', () => {
    const actual = jest.requireActual('@/app-layer/usecases/module-agents');
    return {
        ...actual,
        listModuleAgentsHere: async (db: never, ctx: never, _of: unknown, only?: string) =>
            [...(await actual.readModuleAgents(db, ctx, platform.here.filter((id) => !only || id === only))).values()].filter((a: { standing: string }) => a.standing === 'READY'),
    };
});

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { AddCommentSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import type { RequestContext } from '@/app-layer/types';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { listAgentWorkItemComments } from '@/app-layer/usecases/pm/agent-reads';
import { askedAgentsOf } from '@/app-layer/usecases/pm/comment-agents';
import { commentMailInTx } from '@/app-layer/usecases/pm/comment-mail';
import { getWorkItemDelegate, stopDelegate } from '@/app-layer/usecases/pm/delegate';
import { getDelegatedWork, reportDelegatedWork } from '@/app-layer/usecases/pm/delegated-work';
import { updateMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { createPage } from '@/app-layer/usecases/pm/page';
import { addPageComment } from '@/app-layer/usecases/pm/page-comment';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, getWorkItem, setWorkItemState, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { markWorkItemAnswer } from '@/app-layer/usecases/pm/work-item-answer';
import { addComment, deleteComment, editComment, getWorkItemActivity, listComments, watchWorkItem } from '@/app-layer/usecases/pm/work-item-collab';
import { createWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { addQuestionType, listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { DELEGATE_LIMITS, DELEGATE_TOOL_NAMES } from '@/lib/pm/delegate/types';
import { encryptField, hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-cag-${SUITE}`;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const savedFiles = process.env.PM_FILES;
/** A word of every comment here, which no audit entry may hold. */
const SECRET = 'xylophone';

const users: Record<string, string> = {};
const agents: Record<string, string> = {};
let orgId = '';
let projectId = '';
let typeId = '';
let questionTypeId = '';
let doneStateId = '';

function as(key: string, over: Partial<RequestContext> = {}, pmRole = 'MEMBER', inflectRole: Role = 'EDITOR'): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId: A,
        tenantSlug: A,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
        ...over,
    });
}
const olive = (over: Partial<RequestContext> = {}) => as('olive', over, 'OWNER', 'OWNER');
const max = (over: Partial<RequestContext> = {}) => as('max', over);
const ana = () => as('ana');

type Inline = { type: string; text?: string; attrs?: Record<string, unknown> };
const chip = (key: string): Inline => ({ type: 'agentMention', attrs: { id: agents[key]! } });
const person = (key: string): Inline => ({ type: 'personMention', attrs: { id: users[key]! } });
const words = (text: string): Inline => ({ type: 'text', text });
const doc = (...content: Inline[]) => ({ type: 'doc', content: [{ type: 'paragraph', content }] });
const holdsAgent = (document: unknown) => JSON.stringify(document).includes('agentMention');

const newItem = (title: string, assignee: string | null = 'ana', more: Record<string, unknown> = {}) => createWorkItem(olive(), { projectId, typeId, title, ...more, assigneeId: assignee && users[assignee] } as never);
/** A comment as its route takes it. */
const ask = (ctx: RequestContext, itemId: string, ...content: Inline[]) => addComment(ctx, itemId, AddCommentSchema.parse({ body: doc(...content) }));
/** A file somebody finished sending for a comment on the item, found clean: what the comment takes and audits. */
async function sentFile(key: string, workItemId: string): Promise<string> {
    const id = randomUUID();
    const now = new Date();
    const month = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    await prisma.storedFile.create({
        data: {
            id, tenantId: A, provider: 'LOCAL', fileName: encryptField('plan.txt'), byteCount: 4, uploadedByUserId: users[key]!, createdAt: now,
            check: 'CLEAN', checkedAt: now, checkEngine: 'test', contentType: 'text/plain', sha256: 'a'.repeat(64), storageKey: `tenants/${A}/pm-files/${month}/${id}`,
        },
    });
    return (await prisma.fileUpload.create({ data: { tenantId: A, uploadedByUserId: users[key]!, parent: 'COMMENT', workItemId, fileName: encryptField('plan.txt'), byteCount: 4, completedAt: now, expiresAt: new Date(now.getTime() + 86_400_000), storedFileId: id } })).id;
}
const sessionsOf = async (itemId: string) => (await getWorkItemDelegate(olive(), itemId)).sessions;
const commentsOf = async (itemId: string) => (await listComments(olive(), itemId)).items;
const refused = (status: number, reason: string, more: Record<string, unknown> = {}) => ({ status, details: expect.objectContaining({ reason, ...more }) });
/** Nothing of a refused comment is left: no comment, session, watcher or audit entry. */
async function nothingWritten(itemId: string) {
    expect(await commentsOf(itemId)).toEqual([]);
    expect(await sessionsOf(itemId)).toEqual([]);
    const { action } = (await prisma.auditLog.findFirst({ where: { tenantId: A, OR: [{ entityId: itemId, action: { not: 'AUTHZ_DENIED' } }, { action: 'COMMENT_ADDED', metadataJson: { path: ['workItemId'], equals: itemId } }] }, orderBy: { createdAt: 'desc' } }))!;
    expect(['WORK_ITEM_CREATED', 'WORK_ITEM_STATE_CHANGED']).toContain(action);
}
const clear = () => prisma.notification.deleteMany({ where: { tenantId: A } });
const rung = async () => {
    const name = new Map(Object.entries(users).map(([k, id]) => [id, k]));
    return (await prisma.notification.findMany({ where: { tenantId: A }, select: { userId: true, type: true } })).map((r) => `${name.get(r.userId)}: ${r.type}`).sort();
};

describeFn('an agent asked by a comment', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        process.env.PM_FILES = '1';
        orgId = (await prisma.organization.create({ data: { name: A, slug: A } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const people: Array<[string, Role]> = [['olive', 'OWNER'], ['max', 'EDITOR'], ['ana', 'EDITOR'], ['nameless', 'EDITOR']];
        for (const [key, role] of people) {
            const email = `pm-cag-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key === 'nameless' ? null : key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } });
        }
        // Two that work elsewhere, one that runs here, and one with nothing to work with.
        for (const [key, keyed] of [['helper', true], ['second', true], ['runner', false], ['idle', false]] as const) {
            const aiSystem = await prisma.aiSystem.create({ data: { tenantId: A, name: `Host ${key}`, ownerUserId: users.olive! } });
            const agent = await prisma.registeredAgent.create({
                data: {
                    tenantId: A,
                    aiSystemId: aiSystem.id,
                    name: key,
                    autonomyLevel: 2,
                    dataAccessScope: 'READ_TENANT_DATA',
                    reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY',
                    ownerUserId: users.olive!,
                    status: 'ACTIVE',
                    riskTier: 'LOW',
                    riskTierScoredAt: new Date(),
                },
            });
            agents[key] = agent.id;
            if (!keyed) continue;
            await prisma.registeredAgentTool.createMany({ data: DELEGATE_TOOL_NAMES.map((toolName) => ({ tenantId: A, agentId: agent.id, toolName, grantedByUserId: users.olive! })) });
            await createApiKey(olive(), { name: `key ${key}`, scopes: ['mcp:read', 'pm:read', 'pm_work_items:read'], agentId: agent.id } as never);
        }
        platform.here = [agents.runner!];
        const teamId = (await createTeam(olive(), { name: 'Core' })).id;
        projectId = (await createProject(olive(), { teamId, name: 'Site', keyPrefix: 'CAG' })).id;
        doneStateId = (await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category: 'DONE' } })).id;
        typeId = (await listWorkItemTypes(olive()))[0]!.id;
        questionTypeId = (await addQuestionType(olive())).id;
    });

    beforeEach(async () => {
        platform.asked = [];
        await clear();
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        if (savedFiles === undefined) delete process.env.PM_FILES;
        else process.env.PM_FILES = savedFiles;
        const mine = { where: { tenantId: A } };
        await prisma.delegateSession.updateMany({ where: { tenantId: A, endedAt: null }, data: { status: 'COMPLETE', endReason: 'FINISHED', endedAt: new Date(), runRequestId: null } });
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.registeredAgentTool.deleteMany(mine);
        await prisma.tenantApiKey.deleteMany(mine);
        await prisma.registeredAgent.deleteMany(mine);
        await prisma.aiSystem.deleteMany(mine);
        await prisma.tenant.update({ where: { id: A }, data: { deletedAt: new Date() } });
        await clear();
        await prisma.notificationOutbox.deleteMany(mine);
        await prisma.workItem.updateMany({ ...mine, data: { assigneeId: null } });
        await prisma.tenantModuleRole.deleteMany(mine);
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        const uids = Object.values(users);
        await deleteAuditRowsForUsers(prisma, uids);
        await prisma.user.deleteMany({ where: { id: { in: uids } } });
        await prisma.$disconnect();
    });

    it('hands the item over in one act: the agent is told the comment as a person reads it, and everybody learns whom it asked', async () => {
        const item = await newItem('Boards', null, { typeId: questionTypeId, dueDate: '2099-01-01', waitingOnUserId: users.ana });
        const comment = await ask(max(), item.id, chip('helper'), words(` order the ${SECRET} with `), person('ana'), words(' and '), person('nameless'));
        const [session] = await sessionsOf(item.id);
        expect(comment.askedAgent).toEqual({ id: agents.helper, name: 'helper', sessionId: session!.id });
        expect(comment.mentions).toEqual([users.ana, users.nameless]);
        expect(session).toMatchObject({ status: 'PENDING', startedByUserId: users.max, agent: { id: agents.helper } });
        // By name and never by id; a member without a name is nobody's address.
        expect(session!.entries).toEqual([expect.objectContaining({ kind: 'PROMPT', authorUserId: users.max, commentId: comment.id, text: `@helper order the ${SECRET} with @ana and @someone` })]);
        expect(await prisma.delegateSession.findUniqueOrThrow({ where: { id: session!.id } })).toMatchObject({ invocation: 'MENTION', startedByRuleId: null });
        expect(session!.entries[0]!.commentDeleted).toBe(false);
        // Nobody was assigned, so Max answers for the work.
        expect(await getWorkItem(ana(), item.id)).toMatchObject({ assigneeId: users.max, delegate: { agentId: agents.helper } });
        // The agent that works elsewhere finds it, and nothing was started here.
        expect(await getDelegatedWork(olive({ agentId: agents.helper }), session!.id)).toMatchObject({ entries: [{ text: expect.stringContaining('@helper order') }] });
        expect(platform.asked).toEqual([]);

        // What each reader is given.
        const [read] = await commentsOf(item.id);
        expect(read).toMatchObject({ id: comment.id, body: comment.body, askedAgent: comment.askedAgent });
        expect(holdsAgent(read!.body)).toBe(true);
        const other = await addComment(ana(), item.id, { body: 'Thanks' });
        expect(other.askedAgent).toBeNull();
        const both = (await commentsOf(item.id)).map((c) => c.askedAgent?.sessionId ?? null);
        expect(both).toEqual([null, session!.id]);
        const told = (await getWorkItemActivity(ana(), item.id)).items.flatMap((e) => (e.kind === 'comment' ? [e.comment.askedAgent?.name ?? null] : []));
        expect(told).toEqual([null, 'helper']);
        const toAgent = (await listAgentWorkItemComments(olive(), item.key, {})).items.map((c) => c.bodyText);
        expect(toAgent[1]).toMatch(new RegExp(`^@helper order the ${SECRET} with <@`));
        // Marked as the answer, it says so there too.
        await markWorkItemAnswer(olive(), item.id, { commentId: comment.id, stateId: doneStateId } as never);
        expect((await getWorkItem(ana(), item.id)).answer).toMatchObject({ askedAgent: comment.askedAgent });

        // Ids in the trail, and nobody's words.
        const trail = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: { in: [item.id, comment.id] } } });
        expect(trail.find((e) => e.action === 'WORK_ITEM_DELEGATED')!.metadataJson).toMatchObject({ delegateAgentId: agents.helper, delegateSessionId: session!.id, invocation: 'MENTION' });
        expect(trail.find((e) => e.action === 'COMMENT_ADDED')!.metadataJson).toMatchObject({ workItemId: item.id, askedAgentId: agents.helper, delegateSessionId: session!.id });
        expect(JSON.stringify(trail)).not.toContain(SECRET);
    });

    it('starts one that runs here, under the author, and brings it a further comment while it works', async () => {
        const item = await newItem('Here');
        const first = await ask(max(), item.id, words('Look, '), chip('runner'));
        const [session] = await sessionsOf(item.id);
        expect(platform.asked).toHaveLength(1);
        expect(platform.asked[0]).toMatchObject({ subjectId: session!.id, agentId: agents.runner, asUserId: users.max });
        expect(platform.asked[0]!.text).toContain('from a person:\nLook, @runner');
        // The assignee keeps answering for the item.
        expect((await getWorkItem(olive(), item.id)).assigneeId).toBe(users.ana);

        // Ana's word to it: the same session, and its run is under way, so none starts.
        const next = await ask(ana(), item.id, chip('runner'), words(' and the oak ones'), chip('runner'));
        expect(next.askedAgent).toEqual(first.askedAgent);
        const [still, ...others] = await sessionsOf(item.id);
        expect(others).toEqual([]);
        expect(still!.entries.map((e) => [e.seq, e.authorUserId, e.commentId, e.text])).toEqual([[1, users.max, first.id, 'Look, @runner'], [2, users.ana, next.id, '@runner and the oak ones@runner']]);
        expect(platform.asked).toHaveLength(1);
        expect(await prisma.auditLog.count({ where: { tenantId: A, entityId: item.id, action: 'WORK_ITEM_DELEGATED' } })).toBe(1);
    });

    it('is not written where the agent cannot be asked, and says why', async () => {
        const item = await newItem('Refused');
        const run = (...content: Inline[]) => ask(max(), item.id, ...content);
        await expect(run(chip('helper'), chip('second'))).rejects.toMatchObject(refused(400, 'ONE_AGENT_A_COMMENT'));
        await expect(run(chip('idle'), words(' now'))).rejects.toMatchObject(refused(409, 'DELEGATE_NOT_AVAILABLE'));
        await expect(run({ type: 'agentMention', attrs: { id: 'no-such-agent' } })).rejects.toMatchObject(refused(409, 'DELEGATE_NOT_AVAILABLE'));
        // Whole or not at all: less for one that runs here, whose run it must fit.
        const long = 'x'.repeat(DELEGATE_LIMITS.runPrompt);
        await expect(run(chip('runner'), words(long))).rejects.toMatchObject(refused(400, 'DELEGATE_TEXT_TOO_LONG', { max: DELEGATE_LIMITS.runPrompt }));
        await expect(run(chip('helper'), words('x'.repeat(DELEGATE_LIMITS.entryText)))).rejects.toMatchObject(refused(400, 'DELEGATE_TEXT_TOO_LONG', { max: DELEGATE_LIMITS.entryText }));
        // One who may comment and not hand work over.
        const may = max().appPermissions;
        const commenter = max({ appPermissions: { ...may, pm_work_items: { ...may.pm_work_items, delegate: false } } });
        await expect(ask(commenter, item.id, chip('helper'))).rejects.toMatchObject(refused(403, 'PM_WORK_ITEMS_DELEGATE_REQUIRED'));
        expect(await prisma.auditLog.count({ where: { tenantId: A, entityId: item.id, action: 'AUTHZ_DENIED' } })).toBe(1);
        await nothingWritten(item.id);
        expect((await getWorkItem(olive(), item.id)).delegate).toBeNull();

        const closed = await newItem('Closed');
        await setWorkItemState(olive(), closed.id, { stateId: doneStateId });
        await expect(ask(max(), closed.id, chip('helper'))).rejects.toMatchObject(refused(409, 'DELEGATE_ITEM_CLOSED'));
        await nothingWritten(closed.id);

        // One item, one agent at work.
        await run(chip('runner'));
        const [session] = await sessionsOf(item.id);
        await expect(run(chip('helper'), words(' too'))).rejects.toMatchObject(refused(409, 'DELEGATE_HELD', { sessionId: session!.id }));
        expect(await commentsOf(item.id)).toHaveLength(1);
        expect(platform.asked).toHaveLength(1);
        // Once it is stopped, the other may be asked.
        await stopDelegate(olive(), item.id);
        expect((await run(chip('helper'), words(' too'))).askedAgent).toMatchObject({ id: agents.helper });
    });

    it('only a person’s own hand asks; every other comment keeps its words and leaves the agent out', async () => {
        const item = await newItem('By other hands');
        const body = [chip('helper'), words(' look at this')];
        const hands: Array<[string, RequestContext]> = [
            ['a key', olive({ apiKeyId: 'key-1', apiKeyModuleLimits: { PM: { projectIds: null } } })],
            ['an agent', olive({ agentId: agents.second })],
            ['an email', max({ pmVia: { via: 'email', emailCommentAddressId: 'a', inboundCommentEmailId: 'b' } })],
            ['an approved proposal', max({ pmVia: { via: 'agent-proposal', agentProposalId: 'p' } })],
            ['a job', { ...(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-automation-event' })), tenantSlug: A, appPermissions: olive().appPermissions, heldModules: ['PM'] }],
        ];
        for (const [, ctx] of hands) {
            const written = await ask(ctx, item.id, ...body);
            expect(written).toMatchObject({ askedAgent: null, body: doc(words(' look at this')) });
        }
        // Spelled as its token in plain text, an agent stays the words it is, whoever writes them.
        const token = `<@agent:${agents.helper}> look`;
        for (const ctx of [hands[0]![1], max()]) {
            expect(await addComment(ctx, item.id, { body: token })).toMatchObject({ askedAgent: null, body: doc(words(token)) });
        }
        // The agent's name and nothing else is nothing once it is left out.
        await expect(ask(hands[0]![1], item.id, chip('helper'))).rejects.toMatchObject(refused(400, 'COMMENT_EMPTY'));

        // Nor does any other text of the module.
        const described = await updateWorkItem(max(), item.id, { description: doc(...body) } as never, item.version);
        expect(described.description).toEqual(doc(words(' look at this')));
        const template = await createWorkItemTemplate(olive(), projectId, { name: 'T', title: 'T', description: doc(...body) } as never);
        expect(template.description).toEqual(doc(words(' look at this')));
        const page = await createPage(olive(), { title: 'Plan', projectId } as never);
        expect((await addPageComment(max(), page.id, { body: doc(...body) } as never)).body).toEqual(doc(words(' look at this')));

        expect(await sessionsOf(item.id)).toEqual([]);
        expect((await commentsOf(item.id)).some((c) => holdsAgent(c.body))).toBe(false);
    });

    it('an edit keeps the agent the comment asked and no other, asks nobody, and a deleted comment changes nothing', async () => {
        const item = await newItem('Edited');
        const { id, askedAgent } = await ask(max(), item.id, chip('helper'), words(' order oak'));
        const edit = (...content: Inline[]) => editComment(max(), item.id, id, { body: doc(...content) });
        expect(await edit(chip('helper'), words(' order pine '), chip('second'))).toMatchObject({ askedAgent, body: doc(chip('helper'), words(' order pine ')) });
        // Read as text by a client and sent back, it is the same agent.
        const asText = await editComment(max(), item.id, id, { body: `<@agent:${agents.helper}> and <@agent:${agents.second}>` });
        expect(asText.body).toEqual(doc(chip('helper'), words(` and <@agent:${agents.second}>`)));
        // Taken out, it was asked all the same.
        expect(await edit(words('Never mind'))).toMatchObject({ askedAgent, body: doc(words('Never mind')) });
        await expect(edit(chip('second'))).rejects.toMatchObject(refused(400, 'COMMENT_EMPTY'));
        // A comment that asked nobody takes none on.
        const quiet = await addComment(max(), item.id, { body: 'Quiet' });
        expect(await editComment(max(), item.id, quiet.id, { body: doc(chip('helper'), words(' now')) })).toMatchObject({ askedAgent: null, body: doc(words(' now')) });

        await deleteComment(max(), item.id, id);
        const sessions = await sessionsOf(item.id);
        expect(sessions).toHaveLength(1);
        // The entry says that its comment is gone, so the page leads nobody to it.
        expect(sessions[0]).toMatchObject({ status: 'PENDING', entries: [{ text: '@helper order oak', commentId: id, commentDeleted: true }] });
    });

    it('of two comments at once one follows the other', async () => {
        const item = await newItem('Two agents');
        const both = await Promise.allSettled([ask(max(), item.id, chip('helper'), words(' one')), ask(ana(), item.id, chip('second'), words(' two'))]);
        expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
        expect(both.find((r) => r.status === 'rejected')).toMatchObject({ reason: refused(409, 'DELEGATE_HELD') });
        expect(await commentsOf(item.id)).toHaveLength(1);
        expect(await sessionsOf(item.id)).toHaveLength(1);

        const same = await newItem('One agent', null);
        await Promise.all([ask(max(), same.id, chip('helper'), words(' one')), ask(ana(), same.id, chip('helper'), words(' two'))]);
        const [session, ...others] = await sessionsOf(same.id);
        expect(others).toEqual([]);
        expect(session!.entries.map((e) => e.seq)).toEqual([1, 2]);
        expect((await commentsOf(same.id)).map((c) => c.askedAgent?.sessionId)).toEqual([session!.id, session!.id]);
    });

    it('a comment, with a file or without, and an agent that writes back at that moment never wait for each other', async () => {
        const item = await newItem('Crossing');
        const { askedAgent } = await ask(max(), item.id, chip('helper'), words(' go'));
        const itself = olive({ agentId: agents.helper });
        await getDelegatedWork(itself, askedAgent!.sessionId);
        for (let i = 0; i < 6; i++) {
            const uploadIds = i % 2 ? [await sentFile('max', item.id)] : [];
            const body = doc(chip('helper'), words(` word ${i}`));
            await Promise.all([addComment(max(), item.id, { body, uploadIds }), reportDelegatedWork(itself, { sessionId: askedAgent!.sessionId, kind: 'QUESTION', text: `Which ${i}?` } as never)]);
        }
        expect((await sessionsOf(item.id))[0]!.entries).toHaveLength(13);
        expect((await commentsOf(item.id)).map((c) => c.attachments.length)).toEqual([1, 0, 1, 0, 1, 0, 0]);
        // The last act of the agent finishes the session; a comment that comes with it is a word to it or a new ask, never lost.
        const [comment] = await Promise.all([ask(max(), item.id, chip('helper'), words(' last')), reportDelegatedWork(itself, { sessionId: askedAgent!.sessionId, kind: 'RESPONSE', text: 'Done.' } as never)]);
        const read = (await sessionsOf(item.id)).find((s) => s.id === comment.askedAgent!.sessionId);
        expect(read!.entries.some((e) => e.commentId === comment.id)).toBe(true);
    });

    it('one act rings a person once: the assignee hears of the agent, a watcher of the comment', async () => {
        const item = await newItem('Bells');
        await watchWorkItem(ana(), item.id);
        await watchWorkItem(olive(), item.id);
        await clear();
        await ask(max(), item.id, chip('helper'), words(' go'));
        expect(await rung()).toEqual(['ana: PM_DELEGATE_STARTED', 'olive: PM_WORK_ITEM_WATCH_UPDATE']);
        // A further word starts nothing, so it is a comment to both.
        await clear();
        await ask(max(), item.id, chip('helper'), words(' on'));
        expect(await rung()).toEqual(['ana: PM_WORK_ITEM_WATCH_UPDATE', 'olive: PM_WORK_ITEM_WATCH_UPDATE']);
        // Who asked to hear of comments hears of each.
        await updateMyPmNotificationPreferences(ana(), [{ type: 'PM_WORK_ITEM_COMMENTED', inApp: true, email: 'OFF' }]);
        await stopDelegate(max(), item.id);
        await clear();
        await ask(max(), item.id, chip('helper'), words(' again'));
        expect(await rung()).toEqual(['ana: PM_DELEGATE_STARTED', 'ana: PM_WORK_ITEM_COMMENTED', 'olive: PM_WORK_ITEM_WATCH_UPDATE']);
    });

    it('its mail names the agent, and to a guest of the project says that it is one', async () => {
        const saved = process.env.PM_EMAIL_COMMENTS;
        process.env.PM_EMAIL_COMMENTS = '1';
        try {
            const email = `pm-cag-gus-${SUITE}@partner.test`;
            users.gus = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'gus' } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.gus, role: 'PROJECT_GUEST' } });
            const item = await newItem('Boards');
            const comment = await ask(max(), item.id, chip('helper'), words(' order them'));
            const mailed = async (...to: string[]) => (await runInPmContext(max(), (db) => commentMailInTx(db, max(), { id: item.id, projectId }, comment.id, to))).text!.text;
            expect(await mailed(users.ana!)).toContain('@helper order them');
            expect(await mailed(users.ana!, users.gus)).toContain('@an agent order them');
        } finally {
            if (saved === undefined) delete process.env.PM_EMAIL_COMMENTS;
            else process.env.PM_EMAIL_COMMENTS = saved;
        }
    });

    it('another workspace learns nothing of it', async () => {
        const item = await newItem('Ours');
        const comment = await ask(max(), item.id, chip('helper'));
        const read = (ctx: RequestContext) => runInPmReadContext(ctx, (db) => askedAgentsOf(db, ctx, [comment.id]));
        expect((await read(olive())).size).toBe(1);
        const theirs = await prisma.tenant.create({ data: { id: `${A}-b`, name: 'B', slug: `${A}-b` } });
        expect((await read({ ...olive(), tenantId: theirs.id })).size).toBe(0);
        await deleteAuditRowsForTenants(prisma, [theirs.id]);
        await prisma.tenant.delete({ where: { id: theirs.id } });
    });
});
