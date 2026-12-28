/**
 * People make a project private, put others in and take them out, and open it again
 * (Islestone module 8.4d; Islestone's roadmap 8.4, same licensor), against a real
 * database, as `app_user`.
 *
 * What a read then answers is the canary's (`pm-project-canary.test.ts`). Here: who may
 * do it, and that whoever may not learns nothing; that what the dialog says is what the
 * act answers and what the job then does, counted from the rows; what a run that stops
 * half way leaves; the limits; and that nothing else in the module can say who sees a
 * project. Two people at once are `pm-project-access-races.test.ts`'s, and what moves
 * between projects is `pm-project-crossing.test.ts`'s.
 */
const queued: Array<{ job: string; payload: Record<string, unknown> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: async (job: string, payload: Record<string, unknown>) => {
        queued.push({ job, payload });
        return { id: 'job' };
    },
}));

import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@prisma/client';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import { ProjectHoldingsRepository } from '@/app-layer/repositories/pm/ProjectHoldingsRepository';
import { SetProjectAccessSchema } from '@/app-layer/schemas/pm/project-access.schemas';
import { SaveProjectTemplateSchema } from '@/app-layer/schemas/pm/template.schemas';
import { CreateProjectSchema, UpdateProjectSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import type { RequestContext } from '@/app-layer/types';
import { createCustomField } from '@/app-layer/usecases/pm/custom-field';
import { createDashboard, setDashboardWidgets } from '@/app-layer/usecases/pm/dashboard';
import { createPage } from '@/app-layer/usecases/pm/page';
import { createProject, deleteProject, listDeletedProjects, restoreProject } from '@/app-layer/usecases/pm/project';
import { addProjectPeople, getProjectAccess, makeProjectPrivate, openPrivateProject, previewProjectAccess, takeOutOfProject } from '@/app-layer/usecases/pm/project-access';
import { cleanUpAfterLostSight } from '@/app-layer/usecases/pm/project-outsiders';
import { saveProjectAsTemplate } from '@/app-layer/usecases/pm/project-template';
import { createSavedView } from '@/app-layer/usecases/pm/saved-view';
import { createWorkItem, getWorkItem } from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { listPmMembers } from '@/app-layer/usecases/pm/work-item-views';
import { createWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { runInPmContext } from '@/lib/pm/db-context';
import { PRIVATE_PROJECTS_MAX, PROJECT_PEOPLE_MAX, STOPS, TAKEN_OFF, type Held } from '@/lib/pm/projects/access';
import { encryptField } from '@/lib/security/encryption';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld, type PmRoleName } from '../helpers/pm-analytics-world';
import { EVERYTHING, clearProjects, holdEverything, stillNamed, type Holdings } from '../helpers/pm-holdings';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);
/** Past the minute in which a run leaves the mark for the next one. */
const LATER = () => new Date(Date.now() + 61_000);
const sealed = (value: unknown) => encryptField(typeof value === 'string' ? value : JSON.stringify(value));

/** Why a call was refused: its status and reason, or its message. */
const refusal = (p: Promise<unknown>) => p.then(() => 'done', (e: { details?: { reason?: string }; status?: number; message: string }) => `${e.status} ${e.details?.reason ?? e.message}`);
const NOT_THERE = '404 Project not found';
const DENIED = '403 PROJECT_PEOPLE_DENIED';

describeFn('who can see a project', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-see');
    let owner: RequestContext;
    let system: RequestContext;
    let n = 0;

    beforeAll(async () => {
        await w.open();
        for (const key of ['lena', 'mia', 'gone']) await w.addMember(key, 'EDITOR', key);
        // Written past the usecase, which gives nobody GUEST before Islestone's 8.4 (decision 820).
        await prisma.tenantModuleRole.create({ data: { tenantId: w.tenantId, userId: w.users.guest!, module: 'PM', role: 'GUEST' } });
        await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: w.users.gone! }, data: { status: 'DEACTIVATED' } });
        owner = w.as('owner');
        system = await buildTenantSystemJobContext({ tenantId: w.tenantId, tenantSlug: w.tenantId, job: 'pm-project-access-test', discriminator: 'x' });
    });
    afterAll(async () => {
        await clearProjects(w);
        await w.close();
    });
    beforeEach(() => {
        queued.length = 0;
    });
    afterEach(() => jest.restoreAllMocks());

    const project = async (over: Partial<Parameters<typeof createProject>[1]> = {}, by: RequestContext = owner) => {
        n += 1;
        return (await createProject(by, { teamId: w.teamId, name: `Site ${n}`, keyPrefix: `SEE${n}`, ...over })).id;
    };
    const as = (key: string, role: PmRoleName = 'MEMBER') => w.as(key, role);
    const who = (...keys: string[]) => keys.map((k) => w.users[k]!);
    const inIt = async (projectId: string) => (await prisma.projectMember.findMany({ where: { projectId }, select: { userId: true } })).map((m) => m.userId).sort();
    const flag = async (projectId: string) => (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { isPrivate: true } })).isPrivate;
    const mark = async (projectId: string) => (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { accessCleanupAskedAt: true } })).accessCleanupAskedAt;
    const entries = (projectId: string, action?: string) => prisma.auditLog.findMany({ where: { tenantId: w.tenantId, entityId: projectId, ...(action ? { action } : { action: { contains: 'PRO' } }) }, orderBy: { createdAt: 'asc' } });
    const tidy = (projectId: string, now = LATER()) => cleanUpAfterLostSight(system, { projectId }, now);
    const pick = (held: Held, of: readonly string[]) => Object.fromEntries(Object.entries(held).filter(([as_]) => of.includes(as_)));

    it('the first private project of a workspace says how many proposals of before it leave the queue, and no later one does', async () => {
        const system_ = await prisma.aiSystem.create({ data: { tenantId: w.tenantId, name: 'Host', ownerUserId: w.users.owner! } });
        const agent = await prisma.registeredAgent.create({
            data: { tenantId: w.tenantId, aiSystemId: system_.id, name: 'Helper', autonomyLevel: 2, dataAccessScope: 'WRITE_TENANT_DATA', reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY', ownerUserId: w.users.owner!, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date() },
        });
        const proposal = (over: Record<string, unknown> = {}) => prisma.agentProposal.create({ data: { tenantId: w.tenantId, kind: 'MODULE', sourceModule: 'PM', moduleAction: 'work_item', payloadJson: sealed({}), agentId: agent.id, ...over } as never });
        await proposal();
        await proposal({ expiresAt: new Date(Date.now() - 1_000) });
        await proposal({ status: 'REJECTED' });
        await proposal({ moduleScopeId: w.projectId });
        const [first, second] = [await project(), await project()];
        const older = async (id: string, change: Parameters<typeof previewProjectAccess>[2]) => (await previewProjectAccess(owner, id, change)).workspace!.olderProposals;
        expect(await older(first, { to: 'PRIVATE', userIds: [] })).toBe(1);
        expect((await makeProjectPrivate(owner, first, { userIds: [] })).ends.workspace!.olderProposals).toBe(1);
        expect([await older(second, { to: 'PRIVATE', userIds: [] }), await older(first, { to: 'OPEN' })]).toEqual([0, 0]);
    });

    describe('the act', () => {
        it('shuts out everybody but those named and the Owners, from that moment', async () => {
            const id = await project();
            for (const key of ['admin', 'lena', 'viewer', 'mia']) expect((await getProjectAccess(w.as(key, key === 'admin' ? 'ADMIN' : key === 'viewer' ? 'VIEWER' : 'MEMBER'), id)).isPrivate).toBe(false);
            const { ends, access } = await makeProjectPrivate(owner, id, { userIds: who('lena', 'viewer') });
            expect([await flag(id), await inIt(id)]).toEqual([true, who('lena', 'viewer').sort()]);
            // The Owner was not named and need not be; everybody with a role but a guest saw it.
            expect(ends.losing.people.map((p) => p.userId).sort()).toEqual(who('admin', 'member', 'mia').sort());
            expect([ends.losing.count, ends.gaining]).toEqual([3, 0]);
            expect(access!.people.map((p) => [p.userId, p.isIn, p.isOwner])).toEqual([[w.users.lena, true, false], [w.users.viewer, true, false], [w.users.owner, false, true]]);
            for (const [ctx, sees] of [[owner, true], [as('lena'), true], [w.as('viewer'), true], [w.as('admin'), false], [as('member'), false], [as('mia'), false]] as const) expect(await refusal(getProjectAccess(ctx, id))).toBe(sees ? 'done' : NOT_THERE);
            // An open project's list of people is empty: everybody sees it.
            expect((await openPrivateProject(owner, id)).access).toMatchObject({ isPrivate: false, people: [], canManage: true, isIn: false });
            expect([await flag(id), await inIt(id)]).toEqual([false, []]);
            expect(await refusal(getProjectAccess(as('mia'), id))).toBe('done');
        });

        it('puts whoever does it in as its first person, unless they are an Owner', async () => {
            const id = await project();
            const { access } = await makeProjectPrivate(w.as('admin'), id, { userIds: who('lena') });
            expect(await inIt(id)).toEqual(who('admin', 'lena').sort());
            expect(access).toMatchObject({ canManage: true, isIn: true });
            const mine = await project();
            await makeProjectPrivate(owner, mine, { userIds: who('owner') });
            expect(await inIt(mine)).toEqual(who('owner'));
            const nobodys = await project();
            await makeProjectPrivate(owner, nobodys, { userIds: [] });
            expect(await inIt(nobodys)).toEqual([]);
        });

        it('says each change once, and refuses one that is made already', async () => {
            const id = await project();
            expect(await refusal(openPrivateProject(owner, id))).toBe('409 PROJECT_NOT_PRIVATE');
            expect(await refusal(addProjectPeople(owner, id, { userIds: who('lena') }))).toBe('409 PROJECT_NOT_PRIVATE');
            expect(await refusal(takeOutOfProject(owner, id, w.users.lena!))).toBe('409 PROJECT_NOT_PRIVATE');
            await makeProjectPrivate(owner, id, { userIds: who('lena') });
            expect(await refusal(makeProjectPrivate(owner, id, { userIds: who('mia') }))).toBe('409 PROJECT_PRIVATE_ALREADY');
            expect(await refusal(takeOutOfProject(owner, id, w.users.mia!))).toBe('404 This person is not in the project.');
            // Somebody who is in it already: nothing changes, nothing is said.
            await addProjectPeople(owner, id, { userIds: who('lena') });
            await addProjectPeople(owner, id, { userIds: who('lena', 'mia', 'mia') });
            await takeOutOfProject(owner, id, w.users.lena!);
            await openPrivateProject(owner, id);
            const said = (await entries(id)).filter((e) => !['PROJECT_CREATED', 'PROJECT_PEOPLE_TAKEN_OFF'].includes(e.action));
            expect(said.map((e) => [e.action, (e.metadataJson as { userIds?: string[] }).userIds])).toEqual([
                ['PROJECT_MADE_PRIVATE', who('lena')],
                ['PROJECT_PEOPLE_ADDED', who('mia')],
                ['PROJECT_PERSON_TAKEN_OUT', who('lena')],
                ['PROJECT_OPENED', who('mia')],
            ]);
            // By id and key alone: the project's name is said only once everybody sees it, a person's never.
            const name = (await prisma.project.findUniqueOrThrow({ where: { id } })).name;
            for (const e of said) {
                const text = JSON.stringify([e.details, e.detailsJson, e.metadataJson]);
                expect(text).not.toMatch(/@example\.com|lena|mia/);
                expect(text.includes(name)).toBe(e.action === 'PROJECT_OPENED');
            }
        });
    });

    describe('who may', () => {
        let open = '';
        let closed = '';
        beforeAll(async () => {
            open = await project();
            closed = await project();
            await makeProjectPrivate(owner, closed, { userIds: who('admin', 'lena', 'viewer') });
        });
        const asked = (ctx: RequestContext, id: string) => [
            refusal(previewProjectAccess(ctx, id, id === open ? { to: 'PRIVATE', userIds: [] } : { to: 'OPEN' })),
            refusal(id === open ? makeProjectPrivate(ctx, id, { userIds: [] }) : openPrivateProject(ctx, id)),
            refusal(addProjectPeople(ctx, id, { userIds: [w.users.mia!] })),
            refusal(takeOutOfProject(ctx, id, w.users.lena!)),
        ];

        it.each<[string, () => RequestContext, () => string, string[]]>([
            // A Member and a Viewer see the project and may not.
            ['a Member, of an open project', () => as('mia'), () => open, Array(4).fill(DENIED)],
            ['a Viewer who is in it', () => w.as('viewer'), () => closed, Array(4).fill(DENIED)],
            // Whoever is not in it finds no project, whatever else they may do.
            ['an Admin, of a project that is not there', () => w.as('admin'), () => 'nowhere', Array(4).fill(NOT_THERE)],
            ['a Member who is not in it', () => as('mia'), () => closed, Array(4).fill(NOT_THERE)],
        ])('is not %s', async (_who, ctx, id, answers) => {
            const answered: string[] = [];
            for (const p of asked(ctx(), id())) answered.push(await p);
            expect(answered).toEqual(answers);
        });

        it('is not an Admin who is not in it, whose answer is the one of a project that is not there', async () => {
            await takeOutOfProject(owner, closed, w.users.admin!);
            for (const p of asked(w.as('admin'), closed)) expect(await p).toBe(NOT_THERE);
            // Nor does naming people say anything: they are not even asked about.
            expect(await refusal(addProjectPeople(w.as('admin'), closed, { userIds: ['nobody'] }))).toBe(NOT_THERE);
            await addProjectPeople(owner, closed, { userIds: who('admin') });
            expect(await refusal(previewProjectAccess(w.as('admin'), closed, { to: 'OPEN' }))).toBe('done');
        });

        it('is no API key, no agent and no job, whoever they act for', async () => {
            // A key limited to the open project finds no other.
            for (const over of [{ apiKeyId: 'key', apiKeyModuleLimits: { PM: { projectIds: [open] } } }, { agentId: 'agent' }, { actorType: 'JOB' }] as Array<Partial<RequestContext>>) {
                const ctx = { ...owner, ...over } as RequestContext;
                expect([over, await refusal(makeProjectPrivate(ctx, open, { userIds: [] })), await refusal(openPrivateProject(ctx, closed)), await refusal(project({ isPrivate: true }, ctx))]).toEqual([over, DENIED, over.apiKeyId ? NOT_THERE : DENIED, DENIED]);
            }
        });

        it('is a Member who made the project private as they made it, for as long as they are in it', async () => {
            const id = await project({ isPrivate: true, userIds: who('lena') }, as('member'));
            expect([await flag(id), await inIt(id)]).toEqual([true, who('lena', 'member').sort()]);
            expect((await getProjectAccess(as('member'), id)).canManage).toBe(true);
            // Lena is a Member too, put in by somebody else.
            expect([(await getProjectAccess(as('lena'), id)).canManage, await refusal(addProjectPeople(as('lena'), id, { userIds: who('mia') }))]).toEqual([false, DENIED]);
            await addProjectPeople(as('member'), id, { userIds: who('mia') });
            await takeOutOfProject(owner, id, w.users.member!);
            // Put back in by the Owner, the project is no longer theirs to share.
            await addProjectPeople(owner, id, { userIds: who('member') });
            expect(await refusal(takeOutOfProject(as('member'), id, w.users.mia!))).toBe(DENIED);
        });

        it('is anybody in it who leaves, a Viewer too, and then finds no project', async () => {
            expect((await getProjectAccess(w.as('viewer'), closed)).isIn).toBe(true);
            const { losing } = await previewProjectAccess(w.as('viewer'), closed, { to: 'WITHOUT', userId: w.users.viewer! });
            expect(losing.people.map((p) => p.userId)).toEqual(who('viewer'));
            expect((await takeOutOfProject(w.as('viewer'), closed, w.users.viewer!)).access).toBeNull();
            expect(await refusal(getProjectAccess(w.as('viewer'), closed))).toBe(NOT_THERE);
        });

        it('can put in active members with a role in Islestone alone, and says no more of the others', async () => {
            const words = '400 PROJECT_PEOPLE_NOT_MEMBERS';
            for (const userId of [w.users.guest!, w.users.gone!, 'nobody', '']) {
                expect([userId, await refusal(addProjectPeople(owner, closed, { userIds: [w.users.mia!, userId] }))]).toEqual([userId, words]);
                expect([userId, await refusal(makeProjectPrivate(owner, open, { userIds: [userId] }))]).toEqual([userId, words]);
                expect([userId, await refusal(project({ isPrivate: true, userIds: [userId] }))]).toEqual([userId, words]);
            }
            // The whole act was refused, not only the one person.
            expect([await inIt(closed), await flag(open)]).toEqual([who('admin', 'lena').sort(), false]);
        });
    });

    describe('what it ends', () => {
        it('is said by number and by name before, answered by the act, and done by the job, row by row', async () => {
            const id = await project();
            const lena = await holdEverything(w, id, 'lena');
            const mia = await holdEverything(w, id, 'mia');
            const change = { to: 'PRIVATE' as const, userIds: who('mia') };
            const before = await previewProjectAccess(owner, id, change);
            expect(before.held).toEqual(EVERYTHING);
            expect(before.heldBy).toEqual([{ userId: w.users.lena, name: 'lena', held: EVERYTHING }]);
            const { ends } = await makeProjectPrivate(owner, id, { userIds: who('mia') });
            expect(ends).toEqual(before);
            // Nothing is taken off anybody by the act itself: that is the job's, queued once and marked.
            expect(await stillNamed(w, lena, 'lena')).toHaveLength(14);
            expect(queued.filter((q) => q.job === 'pm-access-cleanup')).toEqual([{ job: 'pm-access-cleanup', payload: { tenantId: w.tenantId, projectId: id } }]);
            expect(await mark(id)).not.toBeNull();

            // Five items name Lena: assigned and watched, waiting with a field, reviewed, delegated.
            expect(await tidy(id)).toMatchObject({ projects: 1, left: 0, items: 4 });
            expect(await stillNamed(w, lena, 'lena')).toEqual(['DONE', 'REPEAT', 'REPORT_READER']);
            expect(await stillNamed(w, mia, 'mia')).toHaveLength(14);
            expect(await mark(id)).toBeNull();
            // What the dialog called "taken off" is what is gone, and what it called "stops" is what stayed.
            const now = await previewProjectAccess(owner, id, { to: 'OPEN' });
            expect(now.held).toEqual({});
            expect([pick(EVERYTHING, TAKEN_OFF), pick(EVERYTHING, STOPS)].map((h) => Object.keys(h).length)).toEqual([11, 2]);

            // One entry an item and one for the rest, of ids alone; and a second run finds nothing to say.
            const audited = async () => prisma.auditLog.findMany({ where: { tenantId: w.tenantId, OR: [{ entityId: id, action: 'PROJECT_PEOPLE_TAKEN_OFF' }, { entityId: { in: Object.values(lena) }, action: 'WORK_ITEM_PEOPLE_TAKEN_OFF' }] } });
            const said = await audited();
            expect(said).toHaveLength(5);
            for (const e of said) expect(JSON.stringify([e.details, e.metadataJson])).not.toMatch(/lena|Site/);
            await prisma.project.update({ where: { id }, data: { accessCleanupAskedAt: new Date() } });
            expect(await tidy(id)).toMatchObject({ projects: 1, left: 0, items: 0 });
            expect(await audited()).toHaveLength(5);
        });

        it('leaves the review open and flagged when its last reviewer goes, and completes nothing', async () => {
            const id = await project();
            const held = await holdEverything(w, id, 'lena');
            await makeProjectPrivate(owner, id, { userIds: [] });
            await tidy(id);
            const item = await prisma.workItem.findUniqueOrThrow({ where: { id: held.reviewed } });
            const round = await prisma.workItemReviewRound.findFirstOrThrow({ where: { workItemId: held.reviewed }, include: { steps: true } });
            expect([item.stateCategory, round.status, round.steps.map((s) => [s.status, s.endedAt])]).toEqual(['UNSTARTED', 'OPEN', [['OPEN', null]]]);
            // The change is on the item's own record, as any other.
            const last = await prisma.workItemTransition.findFirstOrThrow({ where: { workItemId: held.waits }, orderBy: [{ at: 'desc' }, { id: 'desc' }] });
            expect(last.waitingOnUserId).toBeNull();
        });

        it('is of one person when one is taken out, and of nobody when somebody is put in', async () => {
            const id = await project();
            await makeProjectPrivate(owner, id, { userIds: who('lena', 'mia') });
            const lena = await holdEverything(w, id, 'lena');
            await tidy(id);
            expect(await stillNamed(w, lena, 'lena')).toHaveLength(14);
            const before = await previewProjectAccess(owner, id, { to: 'WITHOUT', userId: w.users.lena! });
            expect(before).toMatchObject({ losing: { count: 1 }, gaining: 0, held: EVERYTHING, workspace: null });
            expect((await takeOutOfProject(owner, id, w.users.lena!)).ends).toEqual(before);
            await tidy(id);
            expect(await stillNamed(w, lena, 'lena')).toEqual(['DONE', 'REPEAT', 'REPORT_READER']);
            const { ends } = await addProjectPeople(owner, id, { userIds: who('lena') });
            expect(ends).toMatchObject({ losing: { count: 0 }, gaining: 1, held: {}, heldBy: [], workspace: null });
            // Nobody lost it, so there is nothing to tidy.
            expect(await mark(id)).toBeNull();
        });

        it('takes nothing off an Owner who is taken out: they see it all the same', async () => {
            const id = await project();
            await makeProjectPrivate(owner, id, { userIds: who('owner') });
            const held = await holdEverything(w, id, 'owner');
            const { ends, access } = await takeOutOfProject(owner, id, w.users.owner!);
            expect(ends).toMatchObject({ losing: { count: 0 }, held: {} });
            expect(access).toMatchObject({ isIn: false, canManage: true });
            await tidy(id);
            expect(await stillNamed(w, held, 'owner')).toHaveLength(14);
        });

        it('says what of the workspace goes on and what stops hearing it, with names for those who may read them', async () => {
            const { tenantId, users } = w;
            const id = await project();
            const by = { createdByUserId: users.owner!, updatedByUserId: users.owner! };
            const rule = (name: string, projectId: string | null, actionType: 'ADD_COMMENT' | 'CREATE_WORK_ITEM' | 'NOTIFY', config: unknown, status: 'ENABLED' | 'DISABLED' = 'ENABLED') =>
                prisma.pmAutomationRule.create({ data: { tenantId, projectId, name, status, triggerEvent: 'WORK_ITEM_CREATED', actionType, actionConfigJson: sealed(config), ...by } as never });
            await rule('Greets', null, 'ADD_COMMENT', { body: 'Seen' });
            await rule('Off', null, 'ADD_COMMENT', { body: 'Seen' }, 'DISABLED');
            await rule('Makes here', null, 'CREATE_WORK_ITEM', { projectId: id, typeId: w.typeId, title: 'Order' });
            await rule('Makes elsewhere', null, 'CREATE_WORK_ITEM', { projectId: w.projectId, typeId: w.typeId, title: 'Order' });
            const connection = await prisma.chatConnection.create({ data: { tenantId, provider: 'SLACK', providerWorkspaceId: 'T0SEE', workspaceNameEncrypted: encryptField('Site chat'), tokenEncrypted: encryptField('made-up'), connectedByUserId: users.owner! } });
            const channel = (name: string) => prisma.chatChannel.create({ data: { tenantId, connectionId: connection.id, providerChannelId: `C${name.toUpperCase()}`, channelNameEncrypted: encryptField(name), addedByUserId: users.owner! } as never });
            const [posts] = [await channel('roof'), await channel('unused')];
            await rule('Posts', id, 'NOTIFY', { words: 'Look', userIds: [], chatChannelIds: [posts.id] });
            const hook = (name: string, projectId: string | null) => prisma.webhook.create({ data: { tenantId, projectId, name, urlEncrypted: sealed('https://a.example.com'), urlHost: 'a.example.com', signingSecretEncrypted: sealed('made-up'), eventNames: ['WORK_ITEM_CREATED'], ...by } as never });
            const [hears] = [await hook('Mirror', null), await hook('Own', id)];
            const item = (await createWorkItem(owner, { projectId: id, typeId: w.typeId, title: 'Told' } as never)).id;
            const delivery = (status: 'PENDING' | 'SUCCEEDED') =>
                prisma.webhookDelivery.create({ data: { tenantId, webhookId: hears.id, cause: 'EVENT', eventName: 'WORK_ITEM_CREATED', entityType: 'WorkItem', entityId: item, idempotencyKey: `whd_${randomUUID().replaceAll('-', '')}`, payloadJson: sealed({}), occurredAt: new Date(), status, ...(status === 'SUCCEEDED' ? { finishedAt: new Date(), attemptCount: 1 } : { nextAttemptAt: new Date() }) } as never });
            await delivery('PENDING');
            await delivery('SUCCEEDED');
            const scope = { filters: { projectId: [id] } };
            for (const visibility of ['SHARED', 'PERSONAL'] as const) await createSavedView(owner, { name: `Views ${visibility}`, visibility, projectId: null, layout: 'LIST', config: { ...scope, sort: 'manual', laneBy: 'none' } } as never);
            const board = await createDashboard(owner, { name: 'Board', visibility: 'SHARED' });
            await setDashboardWidgets(owner, board.id, [{ type: 'COUNTS', title: null, position: { x: 0, y: 0 }, size: { w: 4, h: 4 }, config: { scope, window: { kind: 'weeks', weeks: 4 } } }] as never, board.version);
            const key = (over: Record<string, unknown> = {}) => prisma.tenantApiKey.create({ data: { tenantId, name: 'Key', keyPrefix: randomUUID().slice(0, 8), keyHash: randomUUID(), scopes: ['pm_work_items:read'], createdById: users.owner!, ...over } as never });
            await key();
            await key({ revokedAt: new Date() });
            await key({ scopes: ['controls:read'] });

            const around = { deliveries: 1, apiKeys: 1, views: 1, dashboards: 1, ownRules: 1, ownWebhooks: 1, ownChannels: { count: 1, names: ['roof'] }, makingItems: 1 };
            const said = await previewProjectAccess(owner, id, { to: 'PRIVATE', userIds: [] });
            expect(said.workspace).toMatchObject({ ...around, rules: { count: 3, names: ['Greets', 'Makes here', 'Makes elsewhere'] }, webhooks: { count: 1, names: ['Mirror'] } });
            // A Member who made it private reads the rules, and finds no webhook and no channel on any page: they get the numbers.
            const theirs = await project({ isPrivate: true }, as('member'));
            await rule('Posts there', theirs, 'NOTIFY', { words: 'Look', userIds: [], chatChannelIds: [posts.id] });
            expect((await previewProjectAccess(as('member'), theirs, { to: 'OPEN' })).workspace).toMatchObject({ rules: { count: 3, names: ['Greets', 'Makes here', 'Makes elsewhere'] }, webhooks: { count: 1, names: [] }, ownChannels: { count: 1, names: [] } });
            // Who is put in or taken out changes none of it.
            expect((await previewProjectAccess(as('member'), theirs, { to: 'WITHOUT', userId: w.users.member! })).workspace).toBeNull();
        });

        it('is said of the first twenty people by name, and of the rest by number', async () => {
            const many: string[] = [];
            for (let i = 0; i < 22; i++) many.push(await w.addMember(`crowd${i}`, 'READER', `Crowd ${String(i).padStart(2, '0')}`));
            const id = await project();
            const { losing } = await previewProjectAccess(owner, id, { to: 'PRIVATE', userIds: [] });
            expect([losing.people.length, losing.count]).toEqual([20, 22 + 5]);
            await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: { in: many } }, data: { status: 'DEACTIVATED' } });
        });
    });

    describe('the job', () => {
        const PAGE = 25;
        const assigned = (id: string, userId: string) => prisma.workItem.count({ where: { projectId: id, assigneeId: userId } });
        async function fill(count: number): Promise<string> {
            const id = await project();
            for (let i = 0; i < count; i++) await createWorkItem(owner, { projectId: id, typeId: w.typeId, title: `Item ${i}`, assigneeId: w.users.lena } as never);
            return id;
        }

        it('goes on where it stopped, by the mark alone, and does nothing twice', async () => {
            const id = await fill(PAGE + 5);
            await makeProjectPrivate(owner, id, { userIds: [] });
            const real = ProjectHoldingsRepository.itemsHeldBy;
            let pages = 0;
            const spy = jest.spyOn(ProjectHoldingsRepository, 'itemsHeldBy').mockImplementation((...args) => {
                // The read that finds the items, the first page of them, and the second.
                pages += 1;
                if (pages === 3) throw new Error('the worker stopped');
                return real(...args);
            });
            await expect(tidy(id)).rejects.toThrow('the worker stopped');
            expect([await assigned(id, w.users.lena!), (await mark(id)) !== null]).toEqual([5, true]);
            spy.mockRestore();
            // Nobody queued it again: the quarter hour's sweep names no project and finds the mark.
            expect(await cleanUpAfterLostSight(system, {}, LATER())).toMatchObject({ left: 0, items: 5 });
            expect([await assigned(id, w.users.lena!), await mark(id)]).toEqual([0, null]);
            expect(await prisma.auditLog.count({ where: { tenantId: w.tenantId, action: 'WORK_ITEM_PEOPLE_TAKEN_OFF', metadataJson: { path: ['projectId'], equals: id } } })).toBe(PAGE + 5);
        });

        it('leaves an item alone that moved to an open project after it was found', async () => {
            const [id, open] = [await fill(2), await project()];
            const gone = await prisma.workItem.findFirstOrThrow({ where: { projectId: id }, select: { id: true } });
            await makeProjectPrivate(owner, id, { userIds: [] });
            const real = ProjectHoldingsRepository.itemsHeldBy;
            jest.spyOn(ProjectHoldingsRepository, 'itemsHeldBy').mockImplementationOnce(async (...args) => {
                const found = await real(...args);
                expect(found).toHaveLength(2);
                await moveWorkItemToProject(owner, gone.id, { projectId: open, confirmWhoSees: true });
                return found;
            });
            expect(await tidy(id)).toMatchObject({ projects: 1, items: 1 });
            expect([await assigned(id, w.users.lena!), await assigned(open, w.users.lena!)]).toEqual([0, 1]);
        });

        it('goes through the project once more after the first minute, for a write that was under way', async () => {
            const id = await fill(1);
            await makeProjectPrivate(owner, id, { userIds: [] });
            expect(await tidy(id, new Date())).toMatchObject({ projects: 0, left: 1, items: 1 });
            expect(await mark(id)).not.toBeNull();
            // Somebody assigned by a transaction that had read the project open and commits now.
            await prisma.workItem.updateMany({ where: { projectId: id }, data: { assigneeId: w.users.mia! } });
            expect(await cleanUpAfterLostSight(system, {}, LATER())).toMatchObject({ left: 0, items: 1 });
            expect([await assigned(id, w.users.mia!), await mark(id)]).toEqual([0, null]);
        });

        it('keeps the mark of an act that came while it ran', async () => {
            const id = await fill(1);
            await makeProjectPrivate(owner, id, { userIds: who('mia') });
            const real = ProjectHoldingsRepository.heldBesideItems;
            let again = false;
            jest.spyOn(ProjectHoldingsRepository, 'heldBesideItems').mockImplementation(async (...args) => {
                if (!again) {
                    again = true;
                    await prisma.project.update({ where: { id }, data: { accessCleanupAskedAt: new Date(Date.now() + 5) } });
                }
                return real(...args);
            });
            expect(await tidy(id)).toMatchObject({ projects: 0, left: 1 });
            expect(await mark(id)).not.toBeNull();
        });

        it('takes nobody off a project that was opened again before it came, nor somebody put back', async () => {
            const id = await fill(2);
            await makeProjectPrivate(owner, id, { userIds: [] });
            await openPrivateProject(owner, id);
            expect(await tidy(id)).toMatchObject({ projects: 1, items: 0 });
            await makeProjectPrivate(owner, id, { userIds: [] });
            await addProjectPeople(owner, id, { userIds: who('lena') });
            expect(await tidy(id)).toMatchObject({ projects: 1, items: 0 });
            expect(await assigned(id, w.users.lena!)).toBe(2);
        });

        it('finishes the bells of whoever lost it, and of nobody else', async () => {
            const id = await project();
            const made: string[] = [];
            for (const key of ['lena', 'mia']) made.push((await createWorkItem(owner, { projectId: id, typeId: w.typeId, title: `For ${key}`, assigneeId: w.users[key] } as never)).id);
            const kept = async () => (await prisma.notification.findMany({ where: { tenantId: w.tenantId, sourceModule: 'PM', archivedAt: null, OR: made.map((id) => ({ dedupeKey: { contains: id } })) }, select: { userId: true } })).map((b) => b.userId);
            expect((await kept()).sort()).toEqual(who('lena', 'mia').sort());
            await makeProjectPrivate(owner, id, { userIds: who('mia') });
            expect((await tidy(id)).bells).toBe(1);
            expect(await kept()).toEqual(who('mia'));
        });
    });

    describe('the limits', () => {
        it('holds five hundred people in one project, however they come', async () => {
            const many = Array.from({ length: PROJECT_PEOPLE_MAX + 1 }, (_, i) => `u${i}`);
            const open = await project();
            expect(await refusal(makeProjectPrivate(owner, open, { userIds: many }))).toBe('400 PROJECT_PEOPLE_LIMIT');
            // An Admin comes in too: five hundred others are one too many.
            const closed = await project();
            await makeProjectPrivate(owner, closed, { userIds: who('lena') });
            // Who is in it, as many as it holds but one, written past the people who would have to exist.
            jest.spyOn(ProjectAccessRepository, 'peopleOf').mockResolvedValue(many.slice(0, PROJECT_PEOPLE_MAX - 1).map((userId) => ({ userId, addedById: 'x', createdAt: new Date() })));
            expect(await refusal(addProjectPeople(owner, closed, { userIds: who('mia') }))).toBe('done');
            expect(await refusal(addProjectPeople(owner, closed, { userIds: who('mia', 'viewer') }))).toBe('400 PROJECT_PEOPLE_LIMIT');
        });

        it('holds two thousand private projects in a workspace, deleted ones too, and says so in words', async () => {
            const { tenantId, teamId } = w;
            const id = await project();
            const have = await prisma.project.count({ where: { tenantId, isPrivate: true } });
            await prisma.$executeRaw`
                INSERT INTO "pm"."Project" ("id", "tenantId", "teamId", "name", "keyPrefix", "isPrivate", "deletedAt", "deletedByUserId", "updatedAt")
                SELECT ${tenantId} || '-' || n, ${tenantId}, ${teamId}, 'Full ' || n, 'F' || n, true, CASE WHEN n % 2 = 0 THEN now() END, CASE WHEN n % 2 = 0 THEN ${w.users.owner!} END, now() FROM generate_series(1, ${PRIVATE_PROJECTS_MAX - have - 1}::int) n`;
            try {
                await makeProjectPrivate(owner, id, { userIds: [] });
                const another = await project();
                const full = '409 PRIVATE_PROJECTS_LIMIT';
                expect([await refusal(makeProjectPrivate(owner, another, { userIds: [] })), await refusal(project({ isPrivate: true })), await flag(another)]).toEqual([full, full, false]);
                await openPrivateProject(owner, id);
                expect(await refusal(makeProjectPrivate(owner, another, { userIds: [] }))).toBe('done');
            } finally {
                await prisma.$executeRaw`DELETE FROM "pm"."Project" WHERE "tenantId" = ${tenantId} AND "id" LIKE ${`${tenantId}-%`}`;
            }
        });
    });

    describe('nothing else says who sees a project', () => {
        it('takes the flag or its people in no other body, and none of the acts in a wrong one', () => {
            const refuses = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) => !schema.safeParse(value).success;
            const made = { teamId: 't', name: 'Site', keyPrefix: 'SITE' };
            expect([
                refuses(UpdateProjectSchema, { isPrivate: false }),
                refuses(UpdateProjectSchema, { name: 'Site', userIds: ['u'] }),
                refuses(SaveProjectTemplateSchema, { name: 'T', isPrivate: true }),
                refuses(CreateProjectSchema, { ...made, userIds: ['u'] }),
                refuses(CreateProjectSchema, { ...made, isPrivate: 'yes' }),
                refuses(SetProjectAccessSchema, { isPrivate: false, userIds: [] }),
                refuses(SetProjectAccessSchema, { isPrivate: true }),
                refuses(SetProjectAccessSchema, { isPrivate: true, userIds: Array(501).fill('u') }),
                refuses(SetProjectAccessSchema, { isPrivate: true, userIds: [{ id: 'u' }] }),
            ]).toEqual(Array(9).fill(true));
            expect([refuses(CreateProjectSchema, { ...made, isPrivate: true }), refuses(CreateProjectSchema, made)]).toEqual([false, false]);
        });

        it('carries it into a template never, which a private project makes only once that was asked', async () => {
            const id = await project({ isPrivate: true, userIds: who('lena') });
            await createWorkItemTemplate(owner, id, { name: 'Visit', title: 'A visit', assigneeId: w.users.lena } as never);
            const save = (over = {}) => saveProjectAsTemplate(owner, { fromProjectId: id, name: `From ${id}`, ...over } as never);
            expect(await refusal(save())).toBe('409 TEMPLATE_OF_PRIVATE_PROJECT');
            const template = await save({ confirmPrivate: true });
            const made = await project({ templateId: template.id }, as('member'));
            expect([await flag(made), await inIt(made)]).toEqual([false, []]);
            // Private and from a template, its template's people who will not see it are not in it.
            const closed = await project({ templateId: template.id, isPrivate: true }, as('member'));
            expect([await flag(closed), await prisma.workItemTemplate.findMany({ where: { projectId: closed }, select: { assigneeId: true } })]).toEqual([true, [{ assigneeId: null }]]);
        });

        it('keeps it, and its people, through Recently deleted, and tidies what was missed meanwhile', async () => {
            const id = await project({ isPrivate: true, userIds: who('lena', 'mia') });
            const item = (await createWorkItem(owner, { projectId: id, typeId: w.typeId, title: 'Wall', assigneeId: w.users.mia } as never)).id;
            await deleteProject(owner, id);
            const listed = (await listDeletedProjects(owner)).projects.find((p) => p.id === id);
            expect(listed).toMatchObject({ isPrivate: true });
            // Nobody changes who sees a project that is not there, an Owner neither.
            expect([await refusal(openPrivateProject(owner, id)), await refusal(takeOutOfProject(owner, id, w.users.mia!)), await refusal(getProjectAccess(owner, id))]).toEqual([NOT_THERE, NOT_THERE, NOT_THERE]);
            // Mia's membership ends while it waits, by the row alone.
            await prisma.projectMember.deleteMany({ where: { projectId: id, userId: w.users.mia! } });
            await restoreProject(owner, id);
            expect([await flag(id), await inIt(id), (await mark(id)) !== null]).toEqual([true, who('lena'), true]);
            expect(await refusal(getWorkItem(as('mia'), item))).toMatch(/^404/);
            await tidy(id);
            expect((await prisma.workItem.findUniqueOrThrow({ where: { id: item } })).assigneeId).toBeNull();
        });
    });

    describe('whom a picker offers and a write takes', () => {
        it('is who sees every project asked about, and a project the asker cannot see answers like one that is not there', async () => {
            const id = await project({ isPrivate: true, userIds: who('lena') });
            const names = async (ctx: RequestContext, projectId?: string[]) => (await listPmMembers(ctx, projectId ? { projectId } : {})).map((m) => m.id);
            expect((await names(owner, [id])).sort()).toEqual(who('owner', 'lena').sort());
            expect((await names(owner, [id, w.projectId])).sort()).toEqual(who('owner', 'lena').sort());
            expect((await names(owner)).length).toBeGreaterThan(2);
            const answer = async (projectId: string) => refusal(names(as('mia'), [projectId]));
            expect(await answer(id)).toBe(await answer('nowhere'));
        });

        it('refuses somebody who cannot see it, in words that do not say why', async () => {
            const id = await project({ isPrivate: true, userIds: who('lena') });
            const words = async (userId: string) => {
                const item = await createWorkItem(as('lena'), { projectId: id, typeId: w.typeId, title: 'Wall', assigneeId: userId } as never).then(() => 'done', (e: Error) => e.message);
                const field = await createCustomField(owner, id, { name: `Who ${userId}`, type: 'PERSON' } as never);
                const value = await createWorkItem(as('lena'), { projectId: id, typeId: w.typeId, title: 'Wall', customFields: { [field.id]: userId } } as never).then(() => 'done', (e: Error) => e.message);
                return [item, value.replace(userId, 'X')];
            };
            // A member who is not in it, one who is away, and one who never was: the same words.
            const [mia, gone, nobody] = [await words(w.users.mia!), await words(w.users.gone!), await words('nobody')];
            expect(mia[0]).toBe('The assignee must be an active member who can see this project.');
            expect([gone, nobody]).toEqual([mia, mia]);
            expect((await words(w.users.lena!))[0]).toBe('done');
        });
    });

    it('says nothing of a private project to a stranger who asks for its page tree or makes a page there', async () => {
        const id = await project({ isPrivate: true });
        const make = (projectId: string) => refusal(createPage(as('mia'), { projectId, title: 'Mine' }));
        expect(await make(id)).toBe(await make('nowhere'));
        expect(await runInPmContext(as('mia'), (db) => db.page.count({ where: { projectId: id } }))).toBe(0);
    });
});
