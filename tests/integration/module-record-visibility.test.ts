/**
 * What the Platform's own pages show of a private project (Islestone module 8.4c), by
 * the questions they ask (`usecases/module-record-visibility.ts`), against a real
 * database as `app_user`.
 *
 * The canary (`pm-project-canary.test.ts`) holds that no page says a word of it. What
 * is here is what a missing word does not show: that nothing at all is asked or added
 * while no project is private; where a proposal is kept and that it moves with its
 * item; that a run is given what it is about by the database, and keeps it; what an
 * agent reads in a run and in the next segment of it; rows older than the columns; a
 * workspace that switched the module off; and what stays when the project is purged.
 *
 * The private project is written here as rows; the acts that make one are
 * `pm-project-access.test.ts`'s (8.4d).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Prisma, PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { openProjects, seesProject, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { createAgentProposal, countAgentProposalsAwaitingReview, getAgentProposal, listAgentProposals, visibleProposalWhere } from '@/app-layer/usecases/agent-proposals';
import { assertRunShown, hiddenRunsAmong, isAboutClosed, isRunHidden, readShownRuns, withoutClosedProposals } from '@/app-layer/usecases/module-record-visibility';
import { auditWords, auditWordsByProject, UNSAID } from '@/app-layer/usecases/pm/audit-words';
import { createProject, updateProject } from '@/app-layer/usecases/pm/project';
import { pmRecordScopes } from '@/app-layer/usecases/pm/record-scopes';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { purgeWorkspaceWorkItems, WORK_ITEM_PURGE_DAYS } from '@/app-layer/usecases/pm/work-item-purge';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { getWorkflowRun, listWorkflowRuns, resumeWorkflowRun, startWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import { registerWorkflow } from '@/lib/agentic/workflow-registry';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { MODULES_WITH_SCOPES, recordScopesOf } from '@/lib/modules/record-scopes';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `mrv-${SUITE}`;
const READS = `mrv-reads-${SUITE}`;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const users: Record<string, string> = {};
const projects = {} as Record<'open' | 'closed' | 'other', string>;
let orgId = '';
let typeId = '';
let agentId = '';

/** Everybody but the reader has the Admin role of the workspace, which the pages of agents need; what they are in the module differs. */
function as(key: string, pmRole: string | null, role: Role = 'ADMIN', over: Partial<RequestContext> = {}): RequestContext {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(role, {
        requestId: randomUUID(), tenantId: A, tenantSlug: A, userId: users[key], heldModules: ['PM'], moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never), ...over,
    });
}
const olive = () => as('olive', 'OWNER', 'OWNER');
/** In the closed project; outside it with the module's Admin role; and with no role in the module at all. */
const ivy = () => as('ivy', 'MEMBER');
const adam = () => as('adam', 'ADMIN');
const gus = () => as('gus', null);
const system = () => buildTenantSystemJobContext({ tenantId: A, tenantSlug: A, job: 'mrv-test', discriminator: 'x' });

let n = 0;
const newItem = async (projectId: string, over: Record<string, unknown> = {}) => (await createWorkItem(olive(), { projectId, typeId, title: `Item ${++n}`, ...over } as never)).id;
const isPrivate = (projectId: string, value: boolean) => prisma.project.update({ where: { id: projectId }, data: { isPrivate: value } });
const proposes = async (action: string, payload: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    (await createAgentProposal(olive(), { kind: 'MODULE', moduleAction: { module: 'PM', action }, payload, policyCardVersion: 0, ...over } as never)).id;
const placeOf = (id: string) => prisma.agentProposal.findUniqueOrThrow({ where: { id }, select: { sourceModule: true, moduleRecordId: true, moduleScopeId: true } });
const aboutOf = (id: string) => prisma.workflowRun.findUniqueOrThrow({ where: { id }, select: { sourceModule: true, moduleScopeId: true } });
/** A run as the engine leaves it, and the module's request that names it, which is all that says what it is about. */
async function newRun(about: { groupId: string | null } | null, over: Partial<Prisma.WorkflowRunUncheckedCreateInput> = {}): Promise<string> {
    const { id } = await prisma.workflowRun.create({ data: { tenantId: A, workflowKey: 'agent-profile', status: 'COMPLETED', startedByUserId: users.ivy, readPersonalData: false, ...over } });
    if (about) await requestOf(id, about.groupId);
    return id;
}
async function requestOf(runId: string, groupId: string | null) {
    const request = await prisma.moduleAgentRun.create({ data: { id: randomUUID(), tenantId: A, module: 'PM', subjectId: randomUUID(), agentId, asUserId: users.ivy!, nextAttemptAt: new Date() } });
    await prisma.moduleAgentRun.update({ where: { id: request.id }, data: { runId, groupId, nextAttemptAt: null } });
}
const idsOf = (rows: ReadonlyArray<{ id: string }>) => rows.map((r) => r.id).sort();
const status = (p: Promise<unknown>) => p.then(() => 200, (err: { status?: number }) => err.status ?? 500);

/** How many queries `act` makes in its transaction, by a client that counts them. */
async function counted<T>(ctx: RequestContext, act: (db: PrismaTx) => Promise<T>): Promise<{ answer: T; queries: number }> {
    let queries = 0;
    const answer = await runInTenantContext(ctx, (db) =>
        act(new Proxy(db, {
            get(target, model: string) {
                const of = Reflect.get(target, model) as unknown;
                if (typeof of === 'function') return (...args: unknown[]) => { queries += 1; return (of as (...a: unknown[]) => unknown).apply(target, args); };
                if (!of || typeof of !== 'object') return of;
                return new Proxy(of, { get: (delegate, op: string) => { const call = Reflect.get(delegate, op) as unknown; return typeof call === 'function' ? (...args: unknown[]) => { queries += 1; return (call as (...a: unknown[]) => unknown).apply(delegate, args); } : call; } });
            },
        }) as PrismaTx),
    );
    return { answer, queries };
}

describeFn("what the Platform's pages show of a module's closed records", () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: A, slug: A } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role, pmRole] of [['olive', 'OWNER', 'OWNER'], ['ivy', 'ADMIN', 'MEMBER'], ['adam', 'ADMIN', 'ADMIN'], ['gus', 'ADMIN', null]] as Array<[string, Role, string | null]>) {
            const email = `mrv-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } });
            if (pmRole) await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users[key]!, module: 'PM', role: pmRole } });
        }
        const teamId = (await createTeam(olive(), { name: 'Core' })).id;
        for (const [name, keyPrefix] of [['open', 'MRO'], ['closed', 'MRC'], ['other', 'MRX']] as const) projects[name] = (await createProject(olive(), { teamId, name: `The ${name} one`, keyPrefix })).id;
        await prisma.projectMember.create({ data: { tenantId: A, projectId: projects.closed, userId: users.ivy!, addedById: users.olive! } });
        typeId = (await listWorkItemTypes(olive()))[0]!.id;
        const aiSystem = await prisma.aiSystem.create({ data: { tenantId: A, name: 'Host', ownerUserId: users.olive! } });
        agentId = (
            await prisma.registeredAgent.create({
                data: {
                    tenantId: A, aiSystemId: aiSystem.id, name: 'Helper', autonomyLevel: 1, dataAccessScope: 'READ_TENANT_DATA', reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY', ownerUserId: users.olive!, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date(),
                },
            })
        ).id;
        registerWorkflow({
            key: READS, name: 'Reads the list twice', description: 'Before and after a person.',
            steps: [
                { kind: 'READ', label: 'first', tool: 'pm_list_work_items', args: () => ({}) },
                { kind: 'HUMAN_CHECKPOINT', label: 'review', approvalWindow: '24h' },
                { kind: 'READ', label: 'second', tool: 'pm_list_work_items', args: () => ({}) },
            ],
        });
    });

    /** Each test says itself what is private, and starts with no proposal and no run. */
    beforeEach(async () => {
        await prisma.project.updateMany({ where: { tenantId: A }, data: { isPrivate: false } });
        const mine = { where: { tenantId: A } };
        await prisma.agentProposal.deleteMany(mine);
        await prisma.moduleAgentRun.deleteMany(mine);
        await prisma.workflowRun.deleteMany(mine);
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const mine = { where: { tenantId: A } };
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.agentProposal.deleteMany(mine);
        await prisma.moduleAgentRun.deleteMany(mine);
        await prisma.workflowRun.deleteMany(mine);
        await prisma.registeredAgent.deleteMany(mine);
        await prisma.aiSystem.deleteMany(mine);
        await prisma.tenant.update({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany(mine);
        await prisma.notificationOutbox.deleteMany(mine);
        await prisma.workItem.deleteMany(mine);
        await prisma.project.deleteMany(mine);
        await prisma.tenantModuleRole.deleteMany(mine);
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('the one module with records to close is PM, by its own declaration', async () => {
        expect(MODULES_WITH_SCOPES).toEqual(['PM']);
        expect([await recordScopesOf('PM'), await recordScopesOf('CRM'), await recordScopesOf('ERP')]).toEqual([pmRecordScopes, null, null]);
    });

    describe('while no project is private', () => {
        it('adds nothing to a query of proposals, for one cheap read, in a workspace with the module and in one without', async () => {
            const before = { OR: [{ sourceModule: null }, { sourceModule: { in: expect.any(Array) } }] };
            for (const ctx of [olive(), adam(), ivy(), gus()]) {
                expect(await runInTenantContext(ctx, (db) => visibleProposalWhere(ctx, db))).toEqual(before);
                expect((await counted(ctx, (db) => withoutClosedProposals(db, ctx))).answer).toEqual({});
            }
            const asked = async (ctx: RequestContext) => (await counted(ctx, (db) => withoutClosedProposals(db, ctx))).queries;
            expect(await asked(adam())).toBe(1);
            expect(await asked({ ...adam(), heldModules: [] })).toBe(1);
        });

        it('asks a workspace without the module by an index that holds the runs of modules alone', async () => {
            const [index] = await prisma.$queryRaw<Array<{ indexdef: string }>>`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'WorkflowRun_of_a_module'`;
            expect(index?.indexdef).toMatch(/\("tenantId"\) WHERE \("sourceModule" IS NOT NULL\)$/);
        });

        it('reads the runs once, as before, and asks a question more only when one of them is of the module', async () => {
            const read = jest.fn();
            const list = (ctx: RequestContext) =>
                counted(ctx, (db) => readShownRuns(db, ctx, (shown) => {
                    read(shown);
                    return db.workflowRun.findMany({ where: { tenantId: A, ...shown }, select: { id: true, sourceModule: true, moduleScopeId: true }, take: 100 });
                }));
            const own = await newRun(null);
            expect(await list(adam())).toEqual({ answer: [expect.objectContaining({ id: own })], queries: 1 });
            await newRun({ groupId: projects.closed });
            const both = await list(adam());
            expect([both.answer.length, both.queries]).toEqual([2, 2]);
            expect(read.mock.calls).toEqual([[{}], [{}]]);
        });

        it('says every name in the audit log', async () => {
            const say = await runInPmContext(olive(), (db) => auditWords(db, olive(), projects.closed));
            expect([say('The closed one'), say(null), say(undefined)]).toEqual(['The closed one', null, undefined]);
        });
    });

    describe('where a proposal is kept', () => {
        it('is the project of its item, of the item it would stand beneath, or the one it names', async () => {
            const [item, parent] = [await newItem(projects.closed), await newItem(projects.closed)];
            const [on, beneath, alone] = [
                await proposes('comment', { workItem: item, comment: 'Ready?' }),
                await proposes('work_item', { projectId: projects.closed, typeId, title: 'A part', parent }),
                await proposes('work_item', { projectId: projects.open, typeId, title: 'A new one' }),
            ];
            expect(await placeOf(on)).toEqual({ sourceModule: 'PM', moduleRecordId: item, moduleScopeId: projects.closed });
            expect(await placeOf(beneath)).toEqual({ sourceModule: 'PM', moduleRecordId: parent, moduleScopeId: projects.closed });
            expect(await placeOf(alone)).toEqual({ sourceModule: 'PM', moduleRecordId: null, moduleScopeId: projects.open });
        });

        it('moves with the item, so that it is seen where the item is', async () => {
            await isPrivate(projects.closed, true);
            const item = await newItem(projects.open);
            const other = await newItem(projects.open);
            const [moves, stays] = [await proposes('comment', { workItem: item, comment: 'One' }), await proposes('comment', { workItem: other, comment: 'Two' })];
            expect(idsOf(await listAgentProposals(adam()))).toEqual([moves, stays].sort());

            await moveWorkItemToProject(olive(), item, { projectId: projects.closed, confirmWhoSees: true } as never);
            expect((await placeOf(moves)).moduleScopeId).toBe(projects.closed);
            expect(idsOf(await listAgentProposals(adam()))).toEqual([stays]);
            expect(idsOf(await listAgentProposals(ivy()))).toEqual([moves, stays].sort());

            await moveWorkItemToProject(olive(), item, { projectId: projects.open, confirmWhoSees: true } as never);
            expect(idsOf(await listAgentProposals(adam()))).toEqual([moves, stays].sort());
        });

        it('is held to its shape by the database: no group without a module', async () => {
            await expect(prisma.agentProposal.create({ data: { tenantId: A, kind: 'RISK', payloadJson: '{}', moduleScopeId: projects.open } })).rejects.toThrow(/AgentProposal_module_scope_shape/);
            await expect(prisma.workflowRun.create({ data: { tenantId: A, workflowKey: 'x', moduleScopeId: projects.open } })).rejects.toThrow(/WorkflowRun_module_scope_shape/);
        });
    });

    describe('once a project is private', () => {
        /** Two are: Ivy is in the one and not in the other, so only the Owner sees every project. */
        beforeEach(async () => {
            await isPrivate(projects.closed, true);
            await isPrivate(projects.other, true);
        });

        it('a proposal about it is seen by whoever sees the project, whatever else they may read', async () => {
            const [about, elsewhere] = [await proposes('comment', { workItem: await newItem(projects.closed), comment: 'One' }), await proposes('comment', { workItem: await newItem(projects.open), comment: 'Two' })];
            const seen = async (ctx: RequestContext) => idsOf(await listAgentProposals(ctx));
            expect(await seen(olive())).toEqual([about, elsewhere].sort());
            expect(await seen(ivy())).toEqual([about, elsewhere].sort());
            expect(await seen(adam())).toEqual([elsewhere]);
            // Who holds no key of the module reads no proposal of it, as before.
            expect(await seen(gus())).toEqual([]);
            expect(await Promise.all([olive(), ivy(), adam()].map(countAgentProposalsAwaitingReview))).toEqual([2, 2, 1]);
            expect(await Promise.all([ivy(), adam()].map((ctx) => status(getAgentProposal(ctx, about))))).toEqual([200, 404]);
        });

        it('one that does not say its project waits for somebody who sees them all', async () => {
            const { id } = await prisma.agentProposal.create({ data: { tenantId: A, kind: 'MODULE', sourceModule: 'PM', moduleAction: 'comment', payloadJson: '{}' } });
            const seen = (ctx: RequestContext) => runInTenantContext(ctx, async (db) => db.agentProposal.count({ where: { id, ...(await visibleProposalWhere(ctx, db)) } }));
            expect(await Promise.all([olive(), ivy(), adam()].map(seen))).toEqual([1, 0, 0]);
            await isPrivate(projects.other, false);
            expect(await Promise.all([olive(), ivy(), adam()].map(seen))).toEqual([1, 1, 0]);
            await isPrivate(projects.closed, false);
            expect(await Promise.all([olive(), ivy(), adam()].map(seen))).toEqual([1, 1, 1]);
        });

        it('what a run about it proposed is hidden with the run, for whichever register it is', async () => {
            const [closed, open] = [await newRun({ groupId: projects.closed }), await newRun({ groupId: projects.open })];
            const risk = (runId: string | null) => prisma.agentProposal.create({ data: { tenantId: A, kind: 'RISK', payloadJson: '{"title":"A risk"}', runId } });
            const [from, beside, own] = [await risk(closed), await risk(open), await risk(null)];
            expect(idsOf(await listAgentProposals(adam()))).toEqual(idsOf([beside, own]));
            expect(idsOf(await listAgentProposals(ivy()))).toEqual(idsOf([from, beside, own]));
        });

        it('a run about it is to everybody else a run that never was', async () => {
            const [own, open, closed, unsaid] = [await newRun(null), await newRun({ groupId: projects.open }), await newRun({ groupId: projects.closed }), await newRun({ groupId: null })];
            const listed = async (ctx: RequestContext) => idsOf(await listWorkflowRuns(ctx));
            expect(await listed(olive())).toEqual([own, open, closed, unsaid].sort());
            expect(await listed(ivy())).toEqual([own, open, closed].sort());
            expect(await listed(adam())).toEqual([own, open].sort());
            expect(await listed(gus())).toEqual([own, open].sort());
            for (const [ctx, answers] of [[olive(), [200, 200, 200, 200]], [ivy(), [200, 200, 200, 404]], [adam(), [200, 200, 404, 404]], [gus(), [200, 200, 404, 404]]] as const) {
                expect(await Promise.all([own, open, closed, unsaid].map((id) => status(getWorkflowRun(ctx, id))))).toEqual(answers);
                const rows = await Promise.all([own, open, closed, unsaid].map(aboutOf));
                expect(await Promise.all(rows.map((row) => status(assertRunShown(ctx, row))))).toEqual(answers);
                expect(await runInTenantContext(ctx, async (db) => [...(await hiddenRunsAmong(db, ctx, [own, open, closed, unsaid]))].sort())).toEqual([own, open, closed, unsaid].filter((_id, i) => answers[i] === 404).sort());
            }
            // Nor does a reader learn what a run they do see is about: the row's two columns are the server's.
            expect(Object.keys(await getWorkflowRun(ivy(), closed))).not.toEqual(expect.arrayContaining(['moduleScopeId']));
        });

        it('a list of runs is as long without them as with them', async () => {
            const own = await newRun(null, { startedAt: new Date(Date.now() - 60_000) });
            for (let i = 0; i < 3; i++) await newRun({ groupId: projects.closed });
            expect(idsOf(await listWorkflowRuns(adam(), { take: 1 }))).toEqual([own]);
        });

        it('a workspace that gave the module up shows its runs to nobody, and those of open projects as before', async () => {
            const [open, closed] = [await newRun({ groupId: projects.open }), await newRun({ groupId: projects.closed })];
            for (const ctx of [olive(), ivy()]) expect(idsOf(await listWorkflowRuns({ ...ctx, heldModules: [], moduleRoles: undefined }))).toEqual([open]);
            const without = { ...olive(), heldModules: [], moduleRoles: undefined };
            expect(await runInTenantContext(without, async (db) => [await isRunHidden(db, without, await aboutOf(open)), await isRunHidden(db, without, await aboutOf(closed))])).toEqual([false, true]);
        });

        it('nor does it show what a run about a closed one proposed, whichever register that is for', async () => {
            const [open, closed, unsaid] = [await newRun({ groupId: projects.open }), await newRun({ groupId: projects.closed }), await newRun({ groupId: null })];
            const risk = (runId: string | null) => prisma.agentProposal.create({ data: { tenantId: A, kind: 'RISK', payloadJson: '{"title":"A risk"}', runId } });
            const [beside, own] = [await risk(open), await risk(null), await risk(closed), await risk(unsaid)];
            for (const ctx of [olive(), ivy(), gus()]) expect(idsOf(await listAgentProposals({ ...ctx, heldModules: [], moduleRoles: undefined }))).toEqual(idsOf([beside!, own!]));
        });

        it('what it says goes neither into the memory of its agent nor out of the workspace, to whomever it is open', async () => {
            const rows = await Promise.all([await newRun(null), await newRun({ groupId: projects.open }), await newRun({ groupId: projects.closed }), await newRun({ groupId: null })].map(aboutOf));
            for (const ctx of [olive(), ivy(), gus()]) expect(await Promise.all(rows.map((row) => isAboutClosed(ctx, row)))).toEqual([false, false, true, true]);
            for (const id of [projects.closed, projects.other]) await isPrivate(id, false);
            expect(await Promise.all(rows.map((row) => isAboutClosed(olive(), row)))).toEqual([false, false, false, false]);
        });

        it('an entry of the audit log about it says no name, nor one about it and another', async () => {
            await runInPmContext(olive(), async (db) => {
                const said = async (about: Parameters<typeof auditWords>[2]) => (await auditWords(db, olive(), about))('Name');
                expect([await said(projects.open), await said(null), await said([projects.open, null]), await said([])]).toEqual(['Name', 'Name', 'Name', 'Name']);
                expect([await said(projects.closed), await said([projects.open, projects.closed]), await said([null, projects.closed])]).toEqual([UNSAID, UNSAID, UNSAID]);
                const wordsOf = await auditWordsByProject(db, olive(), [projects.open, projects.closed, null]);
                expect([projects.open, projects.closed, null].map((id) => wordsOf(id)('Name'))).toEqual(['Name', UNSAID, 'Name']);
                // Nothing said stays nothing: an entry does not make a name where there was none.
                expect([wordsOf(projects.closed)(null), wordsOf(projects.closed)('')]).toEqual([null, '']);
            });
            await updateProject(olive(), projects.closed, { name: 'The closed one, again' });
            const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, entityId: projects.closed, action: 'PROJECT_UPDATED' }, orderBy: { createdAt: 'desc' } });
            expect(entry.details).toMatch(/^Updated project \[private\]\n/);
            expect(JSON.stringify(entry)).not.toContain('closed one');
        });
    });

    describe('what a run is about', () => {
        it('is written by the database when the request is given its run, and stays when the item moves', async () => {
            const run = await newRun(null);
            expect(await aboutOf(run)).toEqual({ sourceModule: null, moduleScopeId: null });
            await requestOf(run, projects.closed);
            expect(await aboutOf(run)).toEqual({ sourceModule: 'PM', moduleScopeId: projects.closed });
        });

        it('is filled in for the runs whose request is still there, by the last statement of the migration', async () => {
            const [about, own] = [await newRun({ groupId: projects.closed }), await newRun(null)];
            await prisma.$executeRaw`UPDATE "WorkflowRun" SET "sourceModule" = NULL, "moduleScopeId" = NULL WHERE "tenantId" = ${A}`;
            const sql = readFileSync(path.join(process.cwd(), 'prisma/migrations/20270303100000_pm_module_record_scopes/migration.sql'), 'utf8');
            const fill = sql.slice(sql.lastIndexOf('UPDATE "WorkflowRun" r')).replace(/;\s*$/, '');
            await prisma.$executeRawUnsafe(`${fill} AND r."tenantId" = $1`, A);
            expect([await aboutOf(about), await aboutOf(own)]).toEqual([{ sourceModule: 'PM', moduleScopeId: projects.closed }, { sourceModule: null, moduleScopeId: null }]);
        });
    });

    describe('what an agent reads in a run', () => {
        it('is what is open to everybody, and of what is private the project the run is about, for whomever it works', async () => {
            for (const id of [projects.closed, projects.other]) await isPrivate(id, true);
            const run = (moduleScopeId: string | null) => ({ agentRun: { sourceModule: moduleScopeId ? ('PM' as const) : null, moduleScopeId } });
            const sees = async (ctx: RequestContext) => {
                const seen = await runInPmContext(ctx, (db) => visibleProjects(ctx, db));
                return (Object.keys(projects) as Array<keyof typeof projects>).filter((name) => seesProject(seen, projects[name])).sort();
            };
            expect(await sees(olive())).toEqual(['closed', 'open', 'other']);
            expect(await sees({ ...olive(), ...run(null) })).toEqual(['open']);
            expect(await sees({ ...olive(), ...run(projects.closed) })).toEqual(['closed', 'open']);
            expect(await sees({ ...(await system()), ...run(projects.other) })).toEqual(['open', 'other']);
            // It narrows and grants nothing: whoever is outside stays outside.
            expect(await sees({ ...adam(), ...run(projects.closed) })).toEqual(['open']);
            expect(await sees({ ...ivy(), ...run(projects.other) })).toEqual(['open']);
        });

        it('is asked of the run\'s own row in every segment of it, also after a person let it go on', async () => {
            await isPrivate(projects.closed, true);
            const [open, closed] = [await newItem(projects.open, { title: 'An open item' }), await newItem(projects.closed, { title: 'A closed item' })];
            const started = await startWorkflowRun(olive(), READS, {});
            expect(started.status).toBe('AWAITING_APPROVAL');
            // The run is given its request in between, so that one run shows both.
            await requestOf(started.runId, projects.closed);
            await resumeWorkflowRun(olive(), started.runId);
            const said = async (seq: 'asc' | 'desc') => {
                const step = await runInTenantContext(olive(), (db) => db.workflowStep.findFirstOrThrow({ where: { runId: started.runId, kind: 'READ' }, orderBy: { seq } }));
                return [step.outputJson!.includes(open), step.outputJson!.includes(closed)];
            };
            expect(await said('asc')).toEqual([true, false]);
            expect(await said('desc')).toEqual([true, true]);
        });
    });

    it('a purged project stays private for as long as a run or a proposal names it, and an open one stays for neither', async () => {
        const teamId = (await prisma.project.findUniqueOrThrow({ where: { id: projects.open } })).teamId;
        const old = new Date(Date.now() - (WORK_ITEM_PURGE_DAYS + 1) * 86_400_000);
        const made = async (keyPrefix: string, closed: boolean) => (await prisma.project.create({ data: { tenantId: A, teamId, name: keyPrefix, keyPrefix, isPrivate: closed, deletedAt: old } })).id;
        const [run, proposal, unnamed, open] = [await made('MRPA', true), await made('MRPB', true), await made('MRPC', true), await made('MRPD', false)];
        const aboutIt = await newRun({ groupId: run });
        await newRun({ groupId: open });
        await prisma.agentProposal.create({ data: { tenantId: A, kind: 'MODULE', sourceModule: 'PM', moduleAction: 'plan', payloadJson: '{}', moduleScopeId: proposal } });

        await purgeWorkspaceWorkItems(await system());
        const left = await prisma.project.findMany({ where: { id: { in: [run, proposal, unnamed, open] } }, select: { id: true, isPrivate: true, purgedAt: true } });
        expect(left.sort((a, b) => a.id.localeCompare(b.id))).toEqual([run, proposal].sort((a, b) => a.localeCompare(b)).map((id) => ({ id, isPrivate: true, purgedAt: expect.any(Date) })));
        expect(await status(getWorkflowRun(adam(), aboutIt))).toBe(404);
        await prisma.project.deleteMany({ where: { id: { in: [run, proposal] } } });
    });

    it('holds the item of a proposal while it is written, so that a move meets it', async () => {
        const item = await newItem(projects.open);
        await expect(runInPmContext(olive(), (db) => WorkItemRepository.projectIdHeld(db, olive(), item))).resolves.toBe(projects.open);
        await expect(runInPmContext(olive(), (db) => WorkItemRepository.projectIdHeld(db, olive(), 'no-such-item'))).resolves.toBeNull();
        expect(await runInPmContext(olive(), (db) => openProjects(db, A))).toEqual({ kind: 'ALL' });
    });
});
