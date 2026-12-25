/**
 * Whom the PM module tells about an agent session on a work item (Islestone
 * module 6.3b), against a real database as `app_user`, the agent's side through
 * the REAL `/api/mcp` route with a real key:
 *
 *   - the item's assignee hears that somebody else handed it to an agent;
 *   - whoever handed it over and the assignee hear, once each, that the agent
 *     asks something, by email at once, and how its work ended;
 *   - a person who stopped the agent is named, and hears nothing of it; an agent
 *     acts under its key's maker, who hears of it like anybody else;
 *   - an end the item's own change made rings nobody;
 *   - never a word either side wrote, only a member who sees the item, by each
 *     person's choices under the workspace's mute list, once per event.
 */
import { PrismaClient, type NotificationType, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

// Skipped validation leaves these unset, so the suite names them.
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env');
    const set: Record<string, string> = { NOTIFICATIONS_TZ: 'Europe/Sofia', APP_URL: 'https://app.example' };
    return { ...actual, env: new Proxy(actual.env, { get: (target, key) => set[key as string] ?? Reflect.get(target, key) }) };
});

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { POST } from '@/app/api/mcp/route';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { ringDelegateEnded, ringDelegateQuestion, ringDelegateStarted } from '@/app-layer/usecases/pm/bells';
import { delegateWorkItem, promptDelegate, removeDelegate, stopDelegate } from '@/app-layer/usecases/pm/delegate';
import { sweepDelegateSessions } from '@/app-layer/usecases/pm/delegated-work';
import { listPmInbox } from '@/app-layer/usecases/pm/inbox';
import { mailWorkspaceDigests } from '@/app-layer/usecases/pm/notification-digest';
import { updateMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, deleteWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { DELEGATE_TOOL_NAMES } from '@/lib/pm/delegate/types';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-dln-${SUITE}`;
const [, GET_ONE, REPORT] = DELEGATE_TOOL_NAMES;
const MINUTE = 60_000;
/** Words of a prompt, a question and a report: in no bell and no email. */
const SECRET = 'xylophone';
const STARTED = 'PM_DELEGATE_STARTED' as const;
const QUESTION = 'PM_DELEGATE_QUESTION' as const;
const ENDED = 'PM_DELEGATE_ENDED' as const;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const users: Record<string, string> = {};
const agents: Record<string, string> = {};
const address = (key: string) => `pm-dln-${key}-${SUITE}@example.com`;
let orgId = '';
let projectId = '';
let typeId = '';
let doneStateId = '';
/** Helper's key, made by Olive: the agent acts under her. */
let token = '';

function as(key: string, pmRole = 'MEMBER', inflectRole: Role = 'EDITOR'): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId: A,
        tenantSlug: A,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const olive = () => as('olive', 'OWNER', 'OWNER');
const max = () => as('max');
const ana = () => as('ana');

/** One call of the agent's, through the door it uses. */
async function tool(name: string, args: Record<string, unknown>): Promise<{ status: string; endReason?: string; seq?: number }> {
    const req = new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const reply = (await (await POST(req, { params: Promise.resolve({}) } as never)).json()) as { result?: { isError?: boolean; content?: Array<{ text: string }> } };
    if (!reply.result || reply.result.isError) throw new Error(`${name}: ${JSON.stringify(reply)}`);
    return JSON.parse(reply.result.content![0]!.text) as { status: string; endReason?: string; seq?: number };
}
const pickUp = (sessionId: string) => tool(GET_ONE, { sessionId });
const report = (sessionId: string, kind: string) => tool(REPORT, { sessionId, kind, text: `The ${SECRET} of ${kind}` });

const newItem = (title: string, assignee: string | null = 'ana') => createWorkItem(olive(), { projectId, typeId, title, ...(assignee ? { assigneeId: users[assignee] } : {}) } as never);
const clear = async () => {
    await prisma.notification.deleteMany({ where: { tenantId: A } });
    await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
};
/** Ana's item, handed to an agent by somebody, with no bell yet. */
async function handed(title: string, by = olive(), agentKey = 'helper') {
    const item = await newItem(title);
    const { sessions } = await delegateWorkItem(by, item.id, { agentId: agents[agentKey]!, text: `Mind the ${SECRET}` });
    await clear();
    return { item, sessionId: sessions[0]!.id, label: `${item.key} "${title}"` };
}
/** Every bell, as `who: TYPE message`, in a stable order. */
const rung = async () => {
    const name = new Map(Object.entries(users).map(([k, id]) => [id, k]));
    const rows = await prisma.notification.findMany({ where: { tenantId: A }, select: { userId: true, type: true, message: true } });
    return rows.map((r) => `${name.get(r.userId)}: ${r.type} ${r.message}`).sort();
};
/** Every email at once, as `who: subject`. */
const mailed = async () => {
    const name = new Map(Object.keys(users).map((k) => [address(k), k]));
    const rows = await prisma.notificationOutbox.findMany({ where: { tenantId: A, type: { not: 'PM_NOTIFICATION_DIGEST' } } });
    return rows.map((r) => `${name.get(r.toEmail)}: ${r.subject}`).sort();
};
const both = (type: NotificationType, message: string) => [`ana: ${type} ${message}`, `olive: ${type} ${message}`];
const sweep = async (minutes = 0) => sweepDelegateSessions(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-delegate-session-sweep' }), new Date(Date.now() + minutes * MINUTE));
const setRole = (key: string, role: Role) => prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId: A, userId: users[key]! } }, data: { role } });

describeFn("an agent session's notices", () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: A, slug: A } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const people: Array<[string, Role]> = [['olive', 'OWNER'], ['max', 'EDITOR'], ['ana', 'EDITOR'], ['leo', 'EDITOR']];
        for (const [key, role] of people) {
            users[key] = (await prisma.user.create({ data: { email: address(key), emailHash: hashForLookup(address(key)), name: key[0]!.toUpperCase() + key.slice(1) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } });
        }
        for (const [key, name] of [['helper', 'Helper'], ['second', 'Second']] as const) {
            const aiSystem = await prisma.aiSystem.create({ data: { tenantId: A, name: `Host ${name}`, ownerUserId: users.olive! } });
            const agent = await prisma.registeredAgent.create({
                data: {
                    tenantId: A,
                    aiSystemId: aiSystem.id,
                    name,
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
            await prisma.registeredAgentTool.createMany({ data: DELEGATE_TOOL_NAMES.map((toolName) => ({ tenantId: A, agentId: agent.id, toolName, grantedByUserId: users.olive! })) });
            const { plaintext } = await createApiKey(olive(), { name: `key ${name}`, scopes: ['mcp:read', 'pm:read', 'pm_work_items:read'], agentId: agent.id } as never);
            if (key === 'helper') token = plaintext;
        }
        const teamId = (await createTeam(olive(), { name: 'Core' })).id;
        projectId = (await createProject(olive(), { teamId, name: 'Site', keyPrefix: 'DLN' })).id;
        doneStateId = (await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category: 'DONE' } })).id;
        typeId = (await listWorkItemTypes(olive()))[0]!.id;
    });

    afterEach(async () => {
        // Each test's sessions, bells, emails and choices end with it.
        await prisma.delegateSession.updateMany({ where: { tenantId: A, status: { in: ['PENDING', 'ACTIVE', 'AWAITING_INPUT'] } }, data: { status: 'COMPLETE', endReason: 'FINISHED', endedAt: new Date() } });
        await clear();
        await prisma.pmNotificationPreference.deleteMany({ where: { tenantId: A } });
        await prisma.tenantNotificationSettings.deleteMany({ where: { tenantId: A } });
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

    it("the assignee hears who handed their item to which agent, in the bell alone unless they ask for the email", async () => {
        const item = await newItem('Order the boards');
        await clear();
        await delegateWorkItem(max(), item.id, { agentId: agents.helper!, text: `Mind the ${SECRET}` });
        const said = `Max handed ${item.key} "Order the boards" to the agent Helper.`;
        expect(await rung()).toEqual([`ana: ${STARTED} ${said}`]);
        const row = await prisma.notification.findFirstOrThrow({ where: { tenantId: A } });
        const session = await prisma.delegateSession.findFirstOrThrow({ where: { workItemId: item.id } });
        expect(row).toMatchObject({ sourceModule: 'PM', title: 'Your work item was handed to an agent', linkUrl: `/t/${A}/pm/work-items/${item.key}` });
        expect(row.dedupeKey).toBe(`${A}:${STARTED}:${item.id}:${session.id}:${users.ana}`);
        expect(await mailed()).toEqual([]);
        expect((await listPmInbox(ana(), { view: 'unread' })).items.map((i) => i.type)).toEqual([STARTED]);

        await updateMyPmNotificationPreferences(ana(), [{ type: STARTED, inApp: true, email: 'IMMEDIATE' }]);
        const next = await newItem('And the screws');
        await clear();
        await delegateWorkItem(max(), next.id, { agentId: agents.helper! });
        const [mail, ...more] = await prisma.notificationOutbox.findMany({ where: { tenantId: A } });
        expect(more).toEqual([]);
        expect(mail).toMatchObject({ type: STARTED, toEmail: address('ana'), sourceModules: ['PM'] });
        expect(mail!.subject).toContain(`Your work item was handed to an agent: [${next.key}] And the screws`);
        expect(mail!.bodyText).toContain('Max handed a work item to the agent Helper.');
        expect(mail!.bodyText).toContain(`https://app.example/t/${A}/pm/work-items/${next.key}`);
    });

    it('nobody hears that they handed over their own item, or one that became theirs by it', async () => {
        const [own, nobodys] = [await newItem('My own', 'max'), await newItem('Nobody’s', null)];
        await clear();
        for (const item of [own, nobodys]) await delegateWorkItem(max(), item.id, { agentId: agents.helper! });
        expect(await rung()).toEqual([]);
        expect((await prisma.workItem.findUniqueOrThrow({ where: { id: nobodys.id } })).assigneeId).toBe(users.max);
    });

    it('a question reaches whoever handed the item over and its assignee, by email at once, and never says what it asks', async () => {
        const { item, sessionId, label } = await handed('Which floor');
        await pickUp(sessionId);
        await report(sessionId, 'THOUGHT');
        expect(await rung()).toEqual([]);
        const { seq } = await report(sessionId, 'QUESTION');
        // Olive too, under whose key the agent acts: she asked nothing.
        expect(await rung()).toEqual(both(QUESTION, `The agent Helper asks something about ${label}.`));
        const subject = expect.stringContaining(`An agent has a question: [${item.key}] Which floor`);
        const mails = await prisma.notificationOutbox.findMany({ where: { tenantId: A } });
        expect(mails.map((m) => m.toEmail).sort()).toEqual([address('ana'), address('olive')]);
        for (const m of mails) expect(m).toMatchObject({ type: QUESTION, subject, bodyText: expect.stringContaining('The agent Helper asks something about a work item.') });
        const bell = await prisma.notification.findFirstOrThrow({ where: { tenantId: A, userId: users.ana } });
        expect(bell).toMatchObject({ dedupeKey: `${A}:${QUESTION}:${item.id}:${sessionId}:${seq}:${users.ana}`, linkUrl: `/t/${A}/pm/work-items/${item.key}` });
        expect(JSON.stringify([mails, bell])).not.toContain(SECRET);

        // The same event written again, as a retry would, tells nobody twice.
        const session = await prisma.delegateSession.findUniqueOrThrow({ where: { id: sessionId } });
        await runInPmContext(olive(), async (db) => ringDelegateQuestion(db, olive(), session, seq!));
        expect(await rung()).toHaveLength(2);
        expect(await mailed()).toHaveLength(2);

        // One more while it waits is no news: it waits already.
        await clear();
        await report(sessionId, 'QUESTION');
        expect(await rung()).toEqual([]);
        expect(await mailed()).toEqual([]);

        // The next question, after an answer, is one of its own; an answer rings nobody.
        await promptDelegate(ana(), item.id, { text: `The second ${SECRET}` });
        expect(await rung()).toEqual([]);
        await report(sessionId, 'QUESTION');
        expect(await rung()).toHaveLength(2);
        expect(await mailed()).toHaveLength(2);
    });

    it('a person who handed over their own item is told once', async () => {
        const { sessionId, label } = await handed('Hers alone', ana());
        await pickUp(sessionId);
        await report(sessionId, 'QUESTION');
        expect(await rung()).toEqual([`ana: ${QUESTION} The agent Helper asks something about ${label}.`]);
        expect(await mailed()).toHaveLength(1);
    });

    it('an agent that finished or failed says so to both, with no word of its report and no email at once', async () => {
        const done = await handed('Finished');
        await pickUp(done.sessionId);
        await report(done.sessionId, 'RESPONSE');
        expect(await rung()).toEqual(both(ENDED, `The agent Helper finished its work on ${done.label}.`));
        const row = await prisma.notification.findFirstOrThrow({ where: { tenantId: A, userId: users.olive } });
        expect(row).toMatchObject({ title: 'Agent session ended', dedupeKey: `${A}:${ENDED}:${done.item.id}:${done.sessionId}:${users.olive}` });
        expect(await mailed()).toEqual([]);
        const session = await prisma.delegateSession.findUniqueOrThrow({ where: { id: done.sessionId } });
        await runInPmContext(olive(), async (db) => {
            ringDelegateEnded(db, olive(), session, 'FINISHED');
            ringDelegateStarted(db, max(), session);
        });
        expect((await rung()).filter((r) => r.includes(ENDED))).toHaveLength(2);

        const failed = await handed('Failed');
        await updateMyPmNotificationPreferences(olive(), [{ type: ENDED, inApp: true, email: 'IMMEDIATE' }]);
        await pickUp(failed.sessionId);
        await report(failed.sessionId, 'ERROR');
        expect(await rung()).toEqual(both(ENDED, `The agent Helper could not finish its work on ${failed.label}.`));
        expect(await mailed()).toEqual([expect.stringContaining(`olive: Agent session ended: [${failed.item.key}] Failed`)]);
        const kept = JSON.stringify([await prisma.notification.findMany({ where: { tenantId: A } }), await prisma.notificationOutbox.findMany({ where: { tenantId: A } })]);
        expect(kept).not.toContain(SECRET);
    });

    it('the job tells both of a silent agent, one that never came, and one that was stopped or put away', async () => {
        const silent = await handed('Fell silent');
        await pickUp(silent.sessionId);
        expect(await sweep(31)).toEqual({ checked: 1, ended: 1 });
        expect(await rung()).toEqual(both(ENDED, `The agent Helper showed no activity, so its work on ${silent.label} has ended.`));

        const waiting = await handed('Never came');
        expect(await sweep(25 * 60)).toEqual({ checked: 1, ended: 1 });
        expect(await rung()).toEqual(both(ENDED, `The agent Helper showed no activity, so its work on ${waiting.label} has ended.`));

        // Two sessions of one pass: each its own bells.
        const [killed, too] = [await handed('Killed'), await handed('Killed too')];
        const kill = await prisma.agentKillSwitch.create({ data: { tenantId: A, agentId: agents.helper, reason: 'Drill', engagedByUserId: users.olive! } });
        expect(await sweep()).toEqual({ checked: 2, ended: 2 });
        await prisma.agentKillSwitch.delete({ where: { id: kill.id } });
        const stopped = (label: string) => both(ENDED, `The agent Helper was stopped or is no longer active, so its work on ${label} has ended.`);
        expect(await rung()).toEqual([...stopped(killed.label), ...stopped(too.label)].sort());

        const away = await handed('Put away', olive(), 'second');
        await prisma.registeredAgent.update({ where: { id: agents.second }, data: { status: 'SUSPENDED' } });
        expect(await sweep()).toEqual({ checked: 1, ended: 1 });
        await prisma.registeredAgent.update({ where: { id: agents.second }, data: { status: 'ACTIVE' } });
        expect(await rung()).toEqual(both(ENDED, `The agent Second was stopped or is no longer active, so its work on ${away.label} has ended.`));

        // Taken out of the register, it has no name to say.
        const gone = await handed('Out of the register', olive(), 'second');
        await prisma.registeredAgent.update({ where: { id: agents.second }, data: { deletedAt: new Date() } });
        expect(await sweep()).toEqual({ checked: 1, ended: 1 });
        await prisma.registeredAgent.update({ where: { id: agents.second }, data: { deletedAt: null } });
        expect(await rung()).toEqual(both(ENDED, `An agent was stopped or is no longer active, so its work on ${gone.label} has ended.`));
    });

    it('that its starter may no longer hand work over is told to the assignee alone, at the pick-up and by the job', async () => {
        const said = (label: string) => [`ana: ${ENDED} The agent Helper stopped working on ${label}: whoever handed it over may no longer hand work to agents.`];
        const [first, second] = [await handed('At the pick-up', max()), await handed('By the job', max())];
        await setRole('max', 'READER');
        try {
            expect(await pickUp(first.sessionId)).toMatchObject({ status: 'ERROR', endReason: 'STARTER_NOT_AUTHORISED' });
            expect(await rung()).toEqual(said(first.label));
            await clear();
            expect(await sweep()).toEqual({ checked: 1, ended: 1 });
            expect(await rung()).toEqual(said(second.label));
        } finally {
            await setRole('max', 'EDITOR');
        }
    });

    it('a person who stops the agent, or takes it off, is named to the others and hears nothing', async () => {
        const byMax = await handed('Stopped by Max');
        await stopDelegate(max(), byMax.item.id);
        expect(await rung()).toEqual(both(ENDED, `Max stopped the agent Helper from working on ${byMax.label}.`));

        // The agent stays on the item; taken off after its session ended, there is nothing to tell.
        await clear();
        await removeDelegate(max(), byMax.item.id);
        expect(await rung()).toEqual([]);

        const byAna = await handed('Stopped by Ana');
        await stopDelegate(ana(), byAna.item.id);
        expect(await rung()).toEqual([`olive: ${ENDED} Ana stopped the agent Helper from working on ${byAna.label}.`]);

        const off = await handed('Taken off by Olive');
        await removeDelegate(olive(), off.item.id);
        expect(await rung()).toEqual([`ana: ${ENDED} Olive stopped the agent Helper from working on ${off.label}.`]);
    });

    it("an end the item's own change made, and a starter's leaving, ring nobody", async () => {
        const ends = () => rung().then((all) => all.filter((r) => r.includes(ENDED)));
        const reasonOf = async (sessionId: string) => (await prisma.delegateSession.findUniqueOrThrow({ where: { id: sessionId } })).endReason;

        const reassigned = await handed('Another assignee');
        await assignWorkItem(olive(), reassigned.item.id, { assigneeId: users.max! });
        const unassigned = await handed('Nobody answers for it');
        await assignWorkItem(olive(), unassigned.item.id, { assigneeId: null });
        const closed = await handed('Closed');
        await setWorkItemState(olive(), closed.item.id, { stateId: doneStateId });
        const deleted = await handed('Deleted');
        await deleteWorkItem(olive(), deleted.item.id);
        expect(await Promise.all([reassigned, unassigned, closed, deleted].map((s) => reasonOf(s.sessionId)))).toEqual(['ASSIGNEE_CHANGED', 'ASSIGNEE_REMOVED', 'ITEM_CLOSED', 'ITEM_DELETED']);
        expect(await ends()).toEqual([]);

        // Another agent in its place: the assignee hears of the new one alone.
        const swapped = await handed('Another agent');
        await delegateWorkItem(max(), swapped.item.id, { agentId: agents.second! });
        expect(await reasonOf(swapped.sessionId)).toBe('DELEGATE_CHANGED');
        expect(await rung()).toEqual([`ana: ${STARTED} Max handed ${swapped.label} to the agent Second.`]);

        const left = await handed('Leo handed this', as('leo'));
        const { id } = await prisma.tenantMembership.findUniqueOrThrow({ where: { tenantId_userId: { tenantId: A, userId: users.leo! } } });
        await removeTenantMember(olive(), { membershipId: id });
        expect(await reasonOf(left.sessionId)).toBe('STARTER_NOT_AUTHORISED');
        expect(await ends()).toEqual([]);
    });

    it('only a member who still sees the item is told, by bell or email', async () => {
        const { item, sessionId, label } = await handed('Out of sight');
        await pickUp(sessionId);
        // A guest of the module sees no project here.
        await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.ana!, module: 'PM', role: 'GUEST' } });
        try {
            await report(sessionId, 'QUESTION');
            expect(await rung()).toEqual([`olive: ${QUESTION} The agent Helper asks something about ${label}.`]);
            expect(await mailed()).toEqual([expect.stringContaining('olive: ')]);
            await stopDelegate(olive(), item.id);
            await clear();
            await delegateWorkItem(max(), item.id, { agentId: agents.helper! });
            expect(await rung()).toEqual([]);
        } finally {
            await prisma.tenantModuleRole.deleteMany({ where: { tenantId: A, userId: users.ana } });
        }
    });

    it("a type the workspace muted rings nobody, and each person's own choice is asked", async () => {
        await prisma.tenantNotificationSettings.create({ data: { tenantId: A, defaultFromEmail: 'noreply@example.com', mutedInAppTypes: [ENDED] } });
        await updateMyPmNotificationPreferences(ana(), [{ type: QUESTION, inApp: false, email: 'OFF' }]);
        const { sessionId, label } = await handed('Quiet, please');
        await pickUp(sessionId);
        await report(sessionId, 'QUESTION');
        expect(await rung()).toEqual([`olive: ${QUESTION} The agent Helper asks something about ${label}.`]);
        expect(await mailed()).toEqual([expect.stringContaining('olive: ')]);
        await clear();
        await report(sessionId, 'RESPONSE');
        expect(await rung()).toEqual([]);
    });

    it('the daily digest lists an end by default, and never a question that was mailed at once', async () => {
        const { sessionId, label } = await handed('In the morning');
        await pickUp(sessionId);
        await report(sessionId, 'QUESTION');
        await report(sessionId, 'RESPONSE');
        await mailWorkspaceDigests(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-notification-digest' }), new Date(Date.now() + MINUTE));
        const digests = await prisma.notificationOutbox.findMany({ where: { tenantId: A, type: 'PM_NOTIFICATION_DIGEST' } });
        expect(digests.map((d) => d.toEmail).sort()).toEqual([address('ana'), address('olive')]);
        for (const { bodyText } of digests) {
            expect(bodyText).toContain(`Agent session ended: The agent Helper finished its work on ${label}.`);
            expect(bodyText).not.toContain('asks something');
        }
    });
});
