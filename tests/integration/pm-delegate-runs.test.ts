/**
 * An agent session whose agent runs here (Islestone module 6.3c), against a
 * real database as `app_user`. The Platform's engine is stood in for at the seam
 * the module calls it through (`usecases/module-agent-runs.ts`): what it is
 * asked, what it answers, and the results it hands back, late, twice or never.
 *
 *   - handing the item over starts a run under whoever did, after the commit,
 *     with what was written and nothing of the item's own text;
 *   - a run's text is a question, which waits, or the result, which finishes;
 *     what it proposed is listed; an agent's words are cut, never refused, and
 *     withheld with a secret in them;
 *   - one run at a time: a message during a run is kept and starts the next;
 *   - each refusal ends the session with why, but a full house, which waits;
 *   - whoever ends the session, its run is stopped: at once by a person, by the
 *     job where the item or a member's removal did it;
 *   - a result counts once, and a start the process died in is not lost;
 *   - the agent's own tools neither list such a session nor take it.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import type { ModuleRunRequest, ModuleRunResult, ModuleRunStanding, ModuleRunStart, ModuleRunState } from '@/lib/modules/agent-run-types';

/** The Platform's end of the seam: the runs it knows, and what it is about to answer. */
const platform = {
    runs: new Map<string, ModuleRunStanding>(),
    asked: [] as ModuleRunRequest[],
    stopped: [] as string[][],
    /** The next answers, in order; then every run starts. */
    answers: [] as Array<ModuleRunStart | Error>,
    /** Runs while a run is starting, before it is answered. */
    during: null as null | (() => Promise<unknown>),
    stopFails: false,
    here: [] as string[],
    toolNames: [] as unknown[],
};
jest.mock('@/app-layer/usecases/module-agent-runs', () => ({
    startModuleAgentRun: async (_ctx: unknown, request: ModuleRunRequest): Promise<ModuleRunStart> => {
        platform.asked.push(request);
        await platform.during?.();
        const answer = platform.answers.shift() ?? { started: true, runId: `run-of-${request.id}` };
        if (answer instanceof Error) throw answer;
        if (answer.started) platform.runs.set(request.id, { runId: answer.runId, state: 'WORKING' });
        return answer;
    },
    stopModuleAgentRuns: async (_ctx: unknown, ids: readonly string[]) => {
        if (platform.stopFails) throw new Error('the engine is away');
        platform.stopped.push([...ids]);
        for (const id of ids) if (platform.runs.has(id)) platform.runs.set(id, { ...platform.runs.get(id)!, state: 'ENDED' });
    },
    readModuleAgentRuns: async (_db: unknown, _ctx: unknown, ids: readonly string[]) => new Map([...platform.runs].filter(([id]) => ids.includes(id))),
    readModuleSubjectRunTokens: async () => new Map(),
}));
jest.mock('@/app-layer/usecases/module-agents', () => {
    const actual = jest.requireActual('@/app-layer/usecases/module-agents');
    return {
        ...actual,
        listModuleAgentsHere: async (db: never, ctx: never, of: { toolNames: readonly string[] }, only?: string) => {
            platform.toolNames.push(of.toolNames);
            const ids = platform.here.filter((id) => !only || id === only);
            return [...(await actual.readModuleAgents(db, ctx, ids)).values()].filter((a: { standing: string }) => a.standing === 'READY');
        },
    };
});

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { delegateWorkItem, getWorkItemDelegate, listDelegateOptions, promptDelegate, removeDelegate, stopDelegate } from '@/app-layer/usecases/pm/delegate';
import { settleDelegateRun } from '@/app-layer/usecases/pm/delegate-runs';
import { getDelegatedWork, listDelegatedWork, reportDelegatedWork, sweepDelegateSessions } from '@/app-layer/usecases/pm/delegated-work';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { MODULE_RUN_REFUSALS, MODULE_RUN_TEXT_MAX } from '@/lib/modules/agent-run-types';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { CUT_MARK } from '@/lib/pm/delegate/run-text';
import { DELEGATE_LIMITS, DELEGATE_TOOL_NAMES } from '@/lib/pm/delegate/types';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-dlr-${SUITE}`;
const DAY = 24 * 60 * 60_000;
const SECRET = `AKIA${'IOSFODNN7EXAMPLE'}`;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const users: Record<string, string> = {};
const agents: Record<string, string> = {};
let orgId = '';
let projectId = '';
let typeId = '';
let doneStateId = '';

function as(key: string, pmRole = 'MEMBER', inflectRole: Role = 'EDITOR', over: Partial<RequestContext> = {}): RequestContext {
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
const olive = () => as('olive', 'OWNER', 'OWNER');
/** Hands items over, and may not open agent runs. */
const max = () => as('max');
/** The assignee of every item here, who may answer and stop. */
const ana = () => as('ana');
const system = () => buildTenantSystemJobContext({ tenantId: A, job: 'module-agent-run-results' });
const sweep = async (now = new Date()) => sweepDelegateSessions(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-delegate-session-sweep' }), now);

const reason = (code: string) => ({ details: expect.objectContaining({ reason: code }) });
const clear = () => prisma.notification.deleteMany({ where: { tenantId: A } });
/** Every bell of an agent session, as `who: message`, in a stable order. */
const rung = async () => {
    const name = new Map(Object.entries(users).map(([k, id]) => [id, k]));
    const rows = await prisma.notification.findMany({ where: { tenantId: A, type: { in: ['PM_DELEGATE_QUESTION', 'PM_DELEGATE_ENDED'] } }, select: { userId: true, message: true } });
    return rows.map((r) => `${name.get(r.userId)}: ${r.message}`).sort();
};
const both = (message: string) => [`ana: ${message}`, `max: ${message}`];
const lastOf = (itemId: string) => prisma.delegateSession.findFirstOrThrow({ where: { workItemId: itemId }, orderBy: { createdAt: 'desc' } });
const endOf = async (itemId: string) => {
    const { metadataJson } = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, entityId: itemId, action: 'WORK_ITEM_DELEGATE_SESSION_ENDED' }, orderBy: { createdAt: 'desc' } });
    return metadataJson as Record<string, unknown>;
};
/** The newest request the Platform got. */
const asked = () => platform.asked.at(-1)!;

const newItem = (title: string) => createWorkItem(olive(), { projectId, typeId, title, description: 'Mind the xylophone', assigneeId: users.ana } as never);
/** Ana's item, handed by Max to the agent that runs here. */
async function handed(title: string, text: string | null = 'Order the boards') {
    const item = await newItem(title);
    const answer = await delegateWorkItem(max(), item.id, { agentId: agents.runner!, text });
    await clear();
    return { item, label: `${item.key} "${title}"`, answer, sessionId: answer.sessions[0]!.id, request: asked() };
}
/** What the run of a request ended with, handed to the module as the Platform's job does. */
async function settle(request: ModuleRunRequest, over: Partial<ModuleRunResult> = {}) {
    const run = platform.runs.get(request.id);
    if (run) platform.runs.set(request.id, { ...run, state: 'ENDED' });
    const { id, subjectId, agentId, asUserId } = request;
    await settleDelegateRun(await system(), { id, subjectId, agentId, asUserId, runId: run?.runId ?? null, outcome: 'ANSWERED', text: 'Done.', proposals: [], ...over });
}
const entriesOf = async (itemId: string) => (await getWorkItemDelegate(olive(), itemId)).sessions[0]!.entries;

describeFn('an agent session whose agent runs here', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: A, slug: A } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const people: Array<[string, Role]> = [['olive', 'OWNER'], ['max', 'EDITOR'], ['ana', 'EDITOR'], ['leo', 'EDITOR']];
        for (const [key, role] of people) {
            const email = `pm-dlr-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } });
        }
        // One that runs here, one that runs here and has a key too, and one with a key alone.
        for (const [key, keyed] of [['runner', false], ['either', true], ['keyed', true]] as const) {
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
        platform.here = [agents.runner!, agents.either!];
        const teamId = (await createTeam(olive(), { name: 'Core' })).id;
        projectId = (await createProject(olive(), { teamId, name: 'Site', keyPrefix: 'DLR' })).id;
        doneStateId = (await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category: 'DONE' } })).id;
        typeId = (await listWorkItemTypes(olive()))[0]!.id;
    });

    beforeEach(() => {
        platform.runs.clear();
        platform.asked = [];
        platform.stopped = [];
        platform.answers = [];
        platform.during = null;
        platform.stopFails = false;
    });

    afterEach(async () => {
        // Each test's sessions end with it, and hold no run.
        const mine = { tenantId: A, endedAt: null };
        await prisma.delegateSession.updateMany({ where: mine, data: { status: 'COMPLETE', endReason: 'FINISHED', endedAt: new Date(), runRequestId: null } });
        await prisma.delegateSession.updateMany({ where: { tenantId: A, runRequestId: { not: null } }, data: { runRequestId: null } });
        await clear();
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const mine = { where: { tenantId: A } };
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.agentKillSwitch.deleteMany(mine);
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

    it('handed over, at work, asked, answered by the assignee and finished', async () => {
        const { item, label, answer, sessionId, request } = await handed('Boards', '<b>Order</b> the boards');
        expect(request).toEqual({ id: expect.any(String), module: 'PM', subjectId: sessionId, agentId: agents.runner, asUserId: users.max, text: expect.any(String), group: { id: projectId, monthlyTokenBudget: null } });
        for (const said of [item.key, 'Order the boards']) expect(request.text).toContain(said);
        // The item's own words are other people's: the agent reads them through its tool.
        for (const unsaid of ['Boards\n', '"Boards"', 'xylophone']) expect(request.text).not.toContain(unsaid);
        expect(request.text.length).toBeLessThanOrEqual(MODULE_RUN_TEXT_MAX);

        const [session] = answer.sessions;
        expect(session).toMatchObject({ status: 'ACTIVE', runsHere: true, startRefusal: null, startedByUserId: users.max, pickedUpAt: expect.any(Date), lastSignAt: expect.any(Date) });
        // Its run, and its number for whoever may open agent runs alone.
        expect(session!.run).toEqual({ id: null, state: 'WORKING' });
        expect((await getWorkItemDelegate(olive(), item.id)).sessions[0]!.run).toEqual({ id: `run-of-${request.id}`, state: 'WORKING' });

        await settle(request, { text: '\n**QUESTION:** Which <i>supplier</i>?' });
        const asks = (await getWorkItemDelegate(ana(), item.id)).sessions[0]!;
        expect(asks).toMatchObject({ status: 'AWAITING_INPUT', run: null });
        expect(asks.entries.map((e) => [e.kind, e.text, e.authorUserId])).toEqual([['PROMPT', 'Order the boards', users.max], ['QUESTION', 'Which supplier?', null]]);
        expect(await rung()).toEqual(both(`The agent runner asks something about ${label}.`));
        expect(platform.asked).toHaveLength(1);

        // Ana answers, and the run still works under Max, who handed the item over.
        const answered = await promptDelegate(ana(), item.id, { text: 'The first one' });
        expect(answered.sessions[0]).toMatchObject({ status: 'ACTIVE', run: { state: 'WORKING' } });
        expect(platform.asked).toHaveLength(2);
        expect(asked()).toMatchObject({ subjectId: sessionId, asUserId: users.max });
        expect(asked().id).not.toBe(request.id);
        for (const said of ['from a person:\nThe first one', 'You asked:\n> Which supplier?', 'A person wrote:\n> Order the boards']) expect(asked().text).toContain(said);

        await clear();
        await settle(asked(), { text: 'Ordered, due on Friday.' });
        const done = (await getWorkItemDelegate(olive(), item.id)).sessions[0]!;
        expect(done).toMatchObject({ status: 'COMPLETE', endReason: 'FINISHED', endedByUserId: null, run: null });
        expect(done.entries.at(-1)).toMatchObject({ kind: 'RESPONSE', text: 'Ordered, due on Friday.' });
        expect(await rung()).toEqual(both(`The agent runner finished its work on ${label}.`));
        expect(await endOf(item.id)).toMatchObject({ delegateAgentId: agents.runner, delegateSessionId: sessionId, status: 'COMPLETE', endReason: 'FINISHED' });
        expect(await lastOf(item.id)).toMatchObject({ runRequestId: null, runGivenSeq: 3, lastSeq: 4 });
        // Nobody's words in the trail.
        const trail = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: A, entityId: item.id } }));
        for (const said of ['supplier', 'Friday', 'first one']) expect(trail).not.toContain(said);
    });

    it('offers both kinds by name, and one that is both once, as running here', async () => {
        expect((await listDelegateOptions(olive())).map((o) => [o.name, o.runsHere])).toEqual([['either', true], ['keyed', false], ['runner', true]]);
        expect(platform.toolNames).toEqual(expect.arrayContaining([['pm_get_work_item']]));
        const item = await newItem('Which kind');
        expect((await delegateWorkItem(max(), item.id, { agentId: agents.either! })).sessions[0]).toMatchObject({ runsHere: true, status: 'ACTIVE' });
        expect(asked().text).toContain('Nobody wrote a message to you');
        // One that runs elsewhere is waited for: nothing starts it.
        const [elsewhere, before] = (await delegateWorkItem(max(), item.id, { agentId: agents.keyed! })).sessions;
        expect(elsewhere).toMatchObject({ runsHere: false, status: 'PENDING', run: null, startRefusal: null });
        expect(before).toMatchObject({ endReason: 'DELEGATE_CHANGED', runsHere: true });
        expect(platform.asked).toHaveLength(1);
        // The first one's run was stopped with its session.
        expect(platform.stopped).toEqual([[platform.asked[0]!.id]]);
        expect((await prisma.delegateSession.findUniqueOrThrow({ where: { id: before!.id } })).runRequestId).toBeNull();
    });

    it.each(MODULE_RUN_REFUSALS.filter((r) => r !== 'BUSY'))('a run refused as %s ends the session with why', async (refusal) => {
        platform.answers = [{ started: false, refusal }];
        const item = await newItem('Refused');
        const answer = await delegateWorkItem(max(), item.id, { agentId: agents.runner! });
        expect(answer.sessions[0]).toMatchObject({ status: 'ERROR', endReason: 'NOT_STARTED', startRefusal: refusal, pickedUpAt: null, run: null });
        // The agent stays on the item, which may be handed over again.
        expect(answer.delegate).toMatchObject({ id: agents.runner });
        expect(await endOf(item.id)).toMatchObject({ endReason: 'NOT_STARTED', startRefusal: refusal });
        expect(await rung()).toEqual(both(`The agent runner could not finish its work on ${item.key} "Refused".`));
        expect((await lastOf(item.id)).runRequestId).toBeNull();
        expect(await sweep()).toEqual({ checked: 0, ended: 0 });
        expect(platform.asked).toHaveLength(1);
    });

    it('a full house is waited for: the job asks again, and stops asking while it is full', async () => {
        platform.answers = [{ started: false, refusal: 'BUSY' }, { started: false, refusal: 'BUSY' }];
        const first = await handed('First in line');
        expect(first.answer.sessions[0]).toMatchObject({ status: 'PENDING', startRefusal: 'BUSY', run: null, endedAt: null });
        const second = await handed('Second in line');
        expect(await rung()).toEqual([]);

        platform.asked = [];
        platform.answers = [{ started: false, refusal: 'BUSY', noPlace: true }];
        // A day later as at once: silence ends no session of an agent that runs here.
        expect(await sweep(new Date(Date.now() + 2 * DAY))).toEqual({ checked: 2, ended: 0 });
        expect(platform.asked).toHaveLength(1);
        expect(await lastOf(first.item.id)).toMatchObject({ status: 'PENDING', startRefusal: 'BUSY' });

        // Where the month's budget is held for the ones at work, a smaller run may still find room: each is asked for.
        platform.asked = [];
        platform.answers = [{ started: false, refusal: 'BUSY' }, { started: false, refusal: 'BUSY' }];
        expect(await sweep()).toEqual({ checked: 2, ended: 0 });
        expect(platform.asked).toHaveLength(2);

        platform.asked = [];
        platform.answers = [{ started: true, runId: 'r1' }, { started: false, refusal: 'BUDGET' }];
        expect(await sweep()).toEqual({ checked: 2, ended: 1 });
        expect(new Set(platform.asked.map((r) => r.id))).toEqual(new Set([first.request.id, second.request.id]));
        const stood = [await lastOf(first.item.id), await lastOf(second.item.id)].map((s) => [s.status, s.startRefusal]).sort();
        expect(stood).toEqual([['ACTIVE', null], ['ERROR', 'BUDGET']]);
    });

    it('a message to one that waits for a place starts a run that has it; an answer waits for a place too', async () => {
        platform.answers = [{ started: false, refusal: 'BUSY' }];
        const { item, request } = await handed('Said while it waits');
        const said = await promptDelegate(ana(), item.id, { text: 'Only two' });
        expect(said.sessions[0]).toMatchObject({ status: 'ACTIVE', startRefusal: null });
        expect(asked().id).not.toBe(request.id);
        expect(asked().text).toContain('Only two');

        await settle(asked(), { text: 'QUESTION: Which two?' });
        platform.answers = [{ started: false, refusal: 'BUSY' }];
        expect((await promptDelegate(ana(), item.id, { text: 'The long ones' })).sessions[0]).toMatchObject({ status: 'ACTIVE', startRefusal: 'BUSY', run: null });
        const waits = asked();
        expect(await sweep()).toEqual({ checked: 1, ended: 0 });
        expect(asked()).toEqual(waits);
        expect(await lastOf(item.id)).toMatchObject({ status: 'ACTIVE', startRefusal: null, runRequestId: waits.id });

        // One stopped by a person while it waits for a place ended for that reason alone.
        await settle(waits, { text: 'QUESTION: Again?' });
        platform.answers = [{ started: false, refusal: 'BUSY' }];
        await promptDelegate(max(), item.id, { text: 'No' });
        expect((await stopDelegate(ana(), item.id)).sessions[0]).toMatchObject({ endReason: 'ENDED_BY_PERSON', startRefusal: null });
    });

    it('whoever handed the item over is read again at every start', async () => {
        const { item, request, label } = await handed('Max no longer may');
        await settle(request, { text: 'QUESTION: Which floor?' });
        await clear();
        const role = (r: Role) => prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId: A, userId: users.max! } }, data: { role: r } });
        await role('READER');
        try {
            const answered = await promptDelegate(ana(), item.id, { text: 'The second' });
            expect(answered.sessions[0]).toMatchObject({ status: 'ERROR', endReason: 'STARTER_NOT_AUTHORISED', startRefusal: null });
            expect(platform.asked).toHaveLength(1);
            expect(await rung()).toEqual([`ana: The agent runner stopped working on ${label}: whoever handed it over may no longer hand work to agents.`]);
        } finally {
            await role('EDITOR');
        }
        const waiting = await handed('And the job reads it too');
        await role('READER');
        try {
            expect(await sweep()).toEqual({ checked: 1, ended: 1 });
        } finally {
            await role('EDITOR');
        }
        expect(await lastOf(waiting.item.id)).toMatchObject({ endReason: 'STARTER_NOT_AUTHORISED', runRequestId: null });
        expect(platform.stopped).toContainEqual([waiting.request.id]);
    });

    it('what a person writes during a run is kept, and starts the next one when it ends', async () => {
        const { item, request } = await handed('Said meanwhile');
        const said = await promptDelegate(ana(), item.id, { text: 'Leave the screws out' });
        expect(said.sessions[0]).toMatchObject({ status: 'ACTIVE', run: { state: 'WORKING' } });
        expect(platform.asked).toHaveLength(1);

        await settle(request, { text: 'Ordered with the screws.' });
        expect(await lastOf(item.id)).toMatchObject({ status: 'ACTIVE', endReason: null, runRequestId: asked().id });
        expect((await entriesOf(item.id)).map((e) => e.kind)).toEqual(['PROMPT', 'PROMPT', 'RESPONSE']);
        expect(await rung()).toEqual([]);
        expect(platform.asked).toHaveLength(2);
        expect(asked().text).toContain('from a person:\nLeave the screws out');
        expect(asked().text).toContain('You answered:\n> Ordered with the screws.');

        // A question a person has written past waits for nobody.
        await promptDelegate(max(), item.id, { text: 'And the nails' });
        await settle(asked(), { text: 'QUESTION: Which nails?' });
        expect(platform.asked).toHaveLength(3);
        expect(await lastOf(item.id)).toMatchObject({ status: 'ACTIVE', waitsSince: null });
        expect((await entriesOf(item.id)).at(-1)).toMatchObject({ kind: 'QUESTION', text: 'Which nails?' });
        expect(await rung()).toEqual([]);
        await settle(asked());
        expect(await lastOf(item.id)).toMatchObject({ status: 'COMPLETE', endReason: 'FINISHED' });
    });

    it('a result counts once, and one that is not the session’s run not at all', async () => {
        const { item, request } = await handed('Told twice');
        await settle({ ...request, id: 'another-request' }, { text: 'Not mine' });
        await settle({ ...request, subjectId: 'another-session' }, { text: 'Not mine' });
        expect(await entriesOf(item.id)).toHaveLength(1);
        await settle(request, { text: 'QUESTION: Which floor?' });
        await settle(request, { text: 'QUESTION: Which floor?' });
        expect(await entriesOf(item.id)).toHaveLength(2);
        await promptDelegate(ana(), item.id, { text: 'The second' });
        // The first run's result once more, while the second works.
        await settle(request, { text: 'QUESTION: Which floor?' });
        expect(await lastOf(item.id)).toMatchObject({ status: 'ACTIVE', runRequestId: asked().id, lastSeq: 3 });

        // Two deliveries at once: one of them acts.
        await Promise.all([settle(asked(), { text: 'Done' }), settle(asked(), { text: 'Done' })]);
        expect(await lastOf(item.id)).toMatchObject({ status: 'COMPLETE', lastSeq: 4 });
        expect(await prisma.auditLog.count({ where: { tenantId: A, entityId: item.id, action: 'WORK_ITEM_DELEGATE_SESSION_ENDED' } })).toBe(1);
    });

    it.each([
        ['withheld', { outcome: 'WITHHELD', text: null }, 'ANSWER_WITHHELD', 'could not finish its work on'],
        ['failed', { outcome: 'FAILED', text: null }, 'RUN_FAILED', 'could not finish its work on'],
        ['stopped', { outcome: 'STOPPED', text: null }, 'RUN_STOPPED', 'was stopped or is no longer active, so its work on'],
        ['silent', { outcome: 'NO_ANSWER', text: null }, 'AGENT_FAILED', 'could not finish its work on'],
        ['empty', { text: ' <p></p> ' }, 'AGENT_FAILED', 'could not finish its work on'],
        ['a question that asks nothing', { text: '**QUESTION:** ' }, 'AGENT_FAILED', 'could not finish its work on'],
        ['with a secret in it', { text: `QUESTION: Is ${SECRET} the key?` }, 'ANSWER_WITHHELD', 'could not finish its work on'],
    ] as Array<[string, Partial<ModuleRunResult>, string, string]>)('a run that ended %s ends the session', async (_how, over, endReason, said) => {
        const { item, label, request } = await handed('Ended otherwise');
        await settle(request, { ...over, proposals: [{ id: 'prop-1', rationale: 'The stock list says so.', automatic: false }] });
        expect(await lastOf(item.id)).toMatchObject({ status: 'ERROR', endReason, runRequestId: null });
        // What it had proposed waits for approval all the same, so it is shown.
        expect((await entriesOf(item.id)).map((e) => [e.kind, e.text, e.proposalId])).toEqual([['PROMPT', 'Order the boards', null], ['ACTION', 'The stock list says so.', 'prop-1']]);
        const bells = await rung();
        expect(bells).toHaveLength(2);
        expect(bells.every((b) => b.includes(`${said} ${label}`))).toBe(true);
        expect(JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: A, entityId: item.id } }))).not.toContain(SECRET);
    });

    it('lists what a run proposed before what it said, and cuts a long answer', async () => {
        const { item, request } = await handed('Proposals');
        const proposals = [
            { id: 'p1', rationale: '<b>Two</b> are in stock.', automatic: false },
            { id: 'p2', rationale: null, automatic: false },
            { id: 'p3', rationale: `With ${SECRET}`, automatic: false },
            { id: 'p4', rationale: 'r'.repeat(DELEGATE_LIMITS.entryText + 1), automatic: false },
            { id: 'p5', rationale: `With ${SECRET}`, automatic: true },
        ];
        await settle(request, { text: 'w'.repeat(DELEGATE_LIMITS.entryText + 500), proposals });
        const entries = await entriesOf(item.id);
        expect(entries.map((e) => [e.seq, e.kind, e.proposalId])).toEqual([[1, 'PROMPT', null], [2, 'ACTION', 'p1'], [3, 'ACTION', 'p2'], [4, 'ACTION', 'p3'], [5, 'ACTION', 'p4'], [6, 'ACTION', 'p5'], [7, 'RESPONSE', null]]);
        expect(entries.slice(1, 4).map((e) => e.text)).toEqual(['Two are in stock.', 'Proposed a change that waits for a person’s approval.', 'Proposed a change that waits for a person’s approval.']);
        expect(entries[5]!.text).toBe('Made a change by itself, without an approval.');
        for (const e of [entries[4]!, entries[6]!]) {
            expect(e.text).toHaveLength(DELEGATE_LIMITS.entryText);
            expect(e.text.endsWith(CUT_MARK)).toBe(true);
        }
        const raw = await prisma.$queryRaw<Array<{ entryText: string }>>`SELECT "entryText" FROM "pm"."DelegateEntry" WHERE "sessionId" = ${request.subjectId}`;
        for (const { entryText } of raw) expect(entryText).toMatch(/^v[12]:/);
    });

    it('names the keys in an agent’s words that no work item has, of the projects the reader sees, and none of a person’s (gate H7)', async () => {
        const { item, request } = await handed('Checked keys', 'Look at DLR-88888 as well');
        const prefix = item.key.split('-')[0]!;
        const gone = await newItem('Deleted since');
        const { teamId } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { teamId: true } });
        const other = await createProject(olive(), { teamId: teamId!, name: 'Hidden', keyPrefix: 'HIDE' });
        const hidden = await createWorkItem(olive(), { projectId: other.id, typeId, title: 'Theirs' });
        await deleteWorkItem(olive(), gone.id);
        // The key a moved item had still finds it.
        await prisma.workItemKeyAlias.createMany({ data: [[77_777, item.id], [77_778, hidden.id], [77_779, gone.id]].map(([number, workItemId]) => ({ tenantId: A, projectId, number: Number(number), workItemId: String(workItemId) })) });
        const text = `${item.key} and ${hidden.key} wait for ${prefix}-99999, once ${prefix}-77777, ${prefix}-77778 and ${prefix}-77779. ${gone.key} and HIDE-55555 are done, by ISO-27001 and COVID-19. ${prefix}-99999 again.`;
        await settle(request, { text, proposals: [{ id: 'pk1', rationale: `As ${prefix}-66666 says`, automatic: false }] });

        const unknown = async (ctx: RequestContext) => (await getWorkItemDelegate(ctx, item.id)).sessions[0]!.entries.map((e) => [e.kind, e.unknownKeys]);
        expect(await unknown(olive())).toEqual([['PROMPT', undefined], ['ACTION', [`${prefix}-66666`]], ['RESPONSE', [`${prefix}-99999`, `${prefix}-77779`, gone.key, 'HIDE-55555']]]);
        // Whoever does not see that project is not told what it holds, nor that an item was moved there.
        const one = { ...ana(), apiKeyModuleLimits: { PM: { projectIds: [projectId] } } } as RequestContext;
        expect(await unknown(one)).toEqual([['PROMPT', undefined], ['ACTION', [`${prefix}-66666`]], ['RESPONSE', [`${prefix}-99999`, `${prefix}-77778`, `${prefix}-77779`, gone.key]]]);
    });

    it('a session that holds all the entries it may finishes with what its run said last', async () => {
        const { item, request, sessionId } = await handed('Full');
        await prisma.delegateSession.update({ where: { id: sessionId }, data: { lastSeq: DELEGATE_LIMITS.entries - 1 } });
        await settle(request, { text: 'QUESTION: One more?', proposals: [{ id: 'p1', rationale: 'One', automatic: false }, { id: 'p2', rationale: 'Two', automatic: false }] });
        expect(await lastOf(item.id)).toMatchObject({ status: 'COMPLETE', endReason: 'FINISHED', lastSeq: DELEGATE_LIMITS.entries + 1 });
        expect((await entriesOf(item.id)).slice(-2).map((e) => [e.kind, e.text])).toEqual([['ACTION', 'One'], ['RESPONSE', 'One more?']]);
    });

    it('a person stops the run with the session, or with taking the agent off', async () => {
        const stopped = await handed('Stopped');
        expect((await stopDelegate(ana(), stopped.item.id)).sessions[0]).toMatchObject({ status: 'COMPLETE', endReason: 'ENDED_BY_PERSON', endedByUserId: users.ana, run: null });
        expect(platform.stopped).toEqual([[stopped.request.id]]);
        expect((await lastOf(stopped.item.id)).runRequestId).toBeNull();
        // Its result, told afterwards, changes nothing.
        await settle(stopped.request, { outcome: 'STOPPED', text: null });
        expect(await lastOf(stopped.item.id)).toMatchObject({ endReason: 'ENDED_BY_PERSON', lastSeq: 1 });

        const off = await handed('Taken off');
        expect((await removeDelegate(ana(), off.item.id)).delegate).toBeNull();
        expect(platform.stopped).toEqual([[stopped.request.id], [off.request.id]]);

        // An engine that cannot be told is told by the job, and the person's stop stands.
        const later = await handed('Told later');
        platform.stopFails = true;
        expect((await stopDelegate(max(), later.item.id)).sessions[0]).toMatchObject({ endReason: 'ENDED_BY_PERSON' });
        expect((await lastOf(later.item.id)).runRequestId).toBe(later.request.id);
        platform.stopFails = false;
        platform.stopped = [];
        await sweep();
        expect(platform.stopped).toEqual([[later.request.id]]);
        await sweep();
        expect(platform.stopped).toHaveLength(1);
    });

    it('the job stops the runs of sessions the item, a removal or a stopped agent ended', async () => {
        const closed = await handed('Closed');
        await setWorkItemState(olive(), closed.item.id, { stateId: doneStateId });
        const leo = as('leo');
        const item = await newItem('Handed by Leo');
        await delegateWorkItem(leo, item.id, { agentId: agents.runner! });
        const left = asked();
        const membership = await prisma.tenantMembership.findUniqueOrThrow({ where: { tenantId_userId: { tenantId: A, userId: users.leo! } } });
        await removeTenantMember(olive(), { membershipId: membership.id });
        expect(await lastOf(item.id)).toMatchObject({ endReason: 'STARTER_NOT_AUTHORISED', runRequestId: left.id });
        const killed = await handed('Killed');
        expect(platform.stopped).toEqual([]);

        const kill = await prisma.agentKillSwitch.create({ data: { tenantId: A, agentId: agents.runner, reason: 'Drill', engagedByUserId: users.olive! } });
        expect(await sweep()).toEqual({ checked: 1, ended: 1 });
        await prisma.agentKillSwitch.delete({ where: { id: kill.id } });
        expect(await lastOf(killed.item.id)).toMatchObject({ endReason: 'KILLED', runRequestId: null });
        expect(platform.stopped.flat().sort()).toEqual([closed.request.id, left.id, killed.request.id].sort());
        expect(await prisma.delegateSession.count({ where: { tenantId: A, runRequestId: { not: null } } })).toBe(0);
    });

    it('a start that failed or was never told of is made good by the job, with the same request', async () => {
        platform.answers = [new Error('the engine is away')];
        const { item, answer, request } = await handed('Never reached');
        expect(answer.sessions[0]).toMatchObject({ status: 'PENDING', run: null, startRefusal: null });
        expect(await sweep()).toEqual({ checked: 1, ended: 0 });
        expect(platform.asked.map((r) => r.id)).toEqual([request.id, request.id]);
        expect(platform.asked[1]!.text).toBe(request.text);
        expect((await lastOf(item.id)).status).toBe('ACTIVE');
        // One at work is left alone.
        await sweep();
        expect(platform.asked).toHaveLength(2);

        // It started, and nobody was left to say so.
        platform.answers = [new Error('the answer was lost')];
        const lost = await handed('Lost');
        platform.runs.set(lost.request.id, { runId: 'r9', state: 'WORKING' });
        expect((await getWorkItemDelegate(olive(), lost.item.id)).sessions[0]).toMatchObject({ status: 'PENDING', run: { id: 'r9', state: 'WORKING' } });
        await sweep();
        expect(platform.asked.filter((r) => r.id === lost.request.id)).toHaveLength(1);
        expect((await lastOf(lost.item.id)).status).toBe('ACTIVE');
    });

    it('a run at work keeps its session, however long; one whose result never came fails it', async () => {
        const { item, label, request } = await handed('Never told');
        const later = (days: number) => new Date(Date.now() + days * DAY);
        expect(await sweep(later(5))).toEqual({ checked: 1, ended: 0 });
        expect((await lastOf(item.id)).lastSignAt!.getTime()).toBeGreaterThan(later(4).getTime());
        platform.runs.set(request.id, { runId: 'r1', state: 'ENDED' });
        // Its result is on its way.
        expect(await sweep(later(6))).toEqual({ checked: 1, ended: 0 });
        // However long, while the Platform still means to bring it: it waited while the module could only be read (8.1b).
        platform.runs.set(request.id, { runId: 'r1', state: 'ENDED', untold: true });
        expect(await sweep(later(80))).toEqual({ checked: 1, ended: 0 });
        platform.runs.set(request.id, { runId: 'r1', state: 'ENDED' });
        expect(await sweep(later(8))).toEqual({ checked: 1, ended: 1 });
        expect(await lastOf(item.id)).toMatchObject({ status: 'ERROR', endReason: 'RUN_FAILED', runRequestId: null });
        expect(await rung()).toEqual(both(`The agent runner could not finish its work on ${label}.`));
        await settle(request, { text: 'After all' });
        expect(await lastOf(item.id)).toMatchObject({ lastSeq: 1 });
    });

    it('a run the content guard stopped is told once, to whoever handed the item over and its assignee', async () => {
        const { item, label, request, sessionId } = await handed('The xylophone');
        const heard = both(`The agent runner was stopped by the AI safety check while working on ${label}. Open the item to see what you can do.`);
        const minutes = (n: number) => new Date(Date.now() + n * 60_000);
        await sweep(minutes(15));
        expect(await rung()).toEqual([]);

        const held = { runId: 'r1', state: 'HELD_BY_GUARD' as const, heldAt: minutes(20) };
        platform.runs.set(request.id, held);
        const emails = () => prisma.notificationOutbox.count({ where: { tenantId: A, type: 'PM_DELEGATE_QUESTION', subject: { contains: 'stopped' } } });
        const before = await emails();
        await sweep(minutes(30));
        expect(await rung()).toEqual(heard);
        expect((await emails()) - before).toBe(2);
        const bell = await prisma.notification.findFirstOrThrow({ where: { tenantId: A, userId: users.ana!, type: 'PM_DELEGATE_QUESTION' } });
        expect(bell).toMatchObject({ title: 'An agent was stopped', linkUrl: expect.stringContaining(item.key) });

        // It stays stopped: neither the next look nor one of another day says so again, also where the bell itself is gone.
        await clear();
        await sweep(minutes(45));
        await sweep(minutes(3 * 24 * 60));
        expect(await rung()).toEqual([]);
        expect((await emails()) - before).toBe(2);
        expect(await prisma.delegateSession.findUniqueOrThrow({ where: { id: sessionId } })).toMatchObject({ status: 'ACTIVE', runRequestId: request.id });
    });

    it('a run whose session ended while it started is stopped, and one that was over by then is settled', async () => {
        const item = await newItem('Stopped at once');
        platform.during = async () => {
            platform.during = null;
            await stopDelegate(ana(), item.id);
        };
        expect((await delegateWorkItem(max(), item.id, { agentId: agents.runner! })).sessions[0]).toMatchObject({ endReason: 'ENDED_BY_PERSON' });
        // Told twice: before the engine knew the run, and once it did.
        expect(platform.stopped).toEqual([[asked().id], [asked().id]]);
        expect(platform.runs.get(asked().id)).toMatchObject({ state: 'ENDED' });

        const quick = await newItem('Quick');
        platform.during = async () => {
            platform.during = null;
            await settle(asked(), { text: 'QUESTION: Which floor?' });
        };
        expect((await delegateWorkItem(max(), quick.id, { agentId: agents.runner! })).sessions[0]).toMatchObject({ status: 'AWAITING_INPUT', pickedUpAt: expect.any(Date) });
    });

    it('a message must fit a run whole', async () => {
        const long = 'x'.repeat(DELEGATE_LIMITS.runPrompt + 1);
        const item = await newItem('Too long');
        await expect(delegateWorkItem(max(), item.id, { agentId: agents.runner!, text: long })).rejects.toMatchObject({ status: 400, details: { reason: 'DELEGATE_TEXT_TOO_LONG', max: DELEGATE_LIMITS.runPrompt } });
        expect(await prisma.delegateSession.count({ where: { workItemId: item.id } })).toBe(0);
        await delegateWorkItem(max(), item.id, { agentId: agents.runner!, text: long.slice(1) });
        expect(asked().text).toContain(long.slice(1));
        await expect(promptDelegate(max(), item.id, { text: long })).rejects.toMatchObject(reason('DELEGATE_TEXT_TOO_LONG'));
        // One that runs elsewhere takes an entry's length.
        await delegateWorkItem(max(), item.id, { agentId: agents.keyed!, text: long });
    });

    it('the agent’s own tools neither list the session nor take it', async () => {
        const item = await newItem('Not for its key');
        const { sessions } = await delegateWorkItem(max(), item.id, { agentId: agents.either! });
        const itself = as('olive', 'OWNER', 'OWNER', { agentId: agents.either });
        const sessionId = sessions[0]!.id;
        expect(await listDelegatedWork(itself)).toEqual({ items: [], hidden: 0 });
        await expect(getDelegatedWork(itself, sessionId)).rejects.toMatchObject({ status: 404 });
        for (const kind of ['THOUGHT', 'RESPONSE'] as const) await expect(reportDelegatedWork(itself, { sessionId, kind, text: 'From outside' })).rejects.toMatchObject({ status: 404 });
        expect(await lastOf(item.id)).toMatchObject({ status: 'ACTIVE', lastSeq: 0 });
    });

    it('the database holds the rules by itself', async () => {
        const { item, sessionId, request } = await handed('Held by the table');
        const keyed = await newItem('Of a key');
        const elsewhere = (await delegateWorkItem(max(), keyed.id, { agentId: agents.keyed! })).sessions[0]!.id;
        const set = (id: string, data: Record<string, unknown>) => runInPmContext(olive(), (db) => db.delegateSession.updateMany({ where: { id }, data }));
        const now = new Date();

        await expect(set(sessionId, { runsHere: false })).rejects.toThrow(/DELEGATE_SESSION_FIXED/);
        await expect(set(sessionId, { runGivenSeq: 0 })).rejects.toThrow(/DELEGATE_SESSION_FIXED/);
        await expect(set(sessionId, { runGivenSeq: 9 })).rejects.toThrow(/DelegateSession_runs/);
        await expect(set(sessionId, { status: 'AWAITING_INPUT' })).rejects.toThrow(/DelegateSession_runs/);
        for (const data of [{ runRequestId: 'x' }, { startRefusal: 'BUSY' }]) await expect(set(elsewhere, data)).rejects.toThrow(/DelegateSession_runs/);
        await expect(set(sessionId, { startRefusal: 'LATER' })).rejects.toThrow(/DelegateSession_start_refusal/);
        await expect(set(sessionId, { startRefusal: 'BUDGET' })).rejects.toThrow(/DelegateSession_start_refusal/);
        await expect(set(sessionId, { status: 'ERROR', endReason: 'NOT_STARTED', endedAt: now })).rejects.toThrow(/DelegateSession_start_refusal/);
        // The reasons of a run are a session's whose agent runs here.
        await expect(set(elsewhere, { status: 'ERROR', endReason: 'RUN_FAILED', endedAt: now })).rejects.toThrow(/DelegateSession_end_reason/);

        // Ended by the item, it lets go of its run and of nothing else.
        await setWorkItemState(olive(), item.id, { stateId: doneStateId });
        expect((await lastOf(item.id)).runRequestId).toBe(request.id);
        for (const data of [{ runRequestId: 'another' }, { runRequestId: null, lastSeq: 9 }, { endReason: 'FINISHED' }]) await expect(set(sessionId, data)).rejects.toThrow(/DELEGATE_SESSION_ENDED/);
        expect(await set(sessionId, { runRequestId: null })).toEqual({ count: 1 });
        await expect(set(sessionId, { runRequestId: null })).rejects.toThrow(/DELEGATE_SESSION_ENDED/);
    });
});
