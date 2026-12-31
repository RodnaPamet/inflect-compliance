/**
 * An open stream delivers only while the credential that opened it still
 * stands, against the real routes and the real database.
 *
 * A stream is authorized when it opens and then lives for minutes, so what it
 * was opened with has to be asked again: the sign-in session, the person's
 * sessions as a whole, the membership, the workspace, an API key and the agent
 * the key speaks for, and the permission the route asked for. Each case opens
 * a stream the ordinary way, changes one of those, and reads what the stream
 * did next.
 *
 * Only `Date` is faked. A verdict stands for a few seconds, so each case moves
 * the clock past that; the timers, the database driver and the streams run on
 * real time.
 */
const mockSession = jest.fn();
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual<typeof import('@/lib/auth')>('@/lib/auth');
    return { __esModule: true, ...actual, getSessionOrThrow: (...a: unknown[]) => mockSession(...a) };
});

type Emit = (event: { type: string; [k: string]: unknown }) => void;
const mockTurn = jest.fn();
jest.mock('@/app-layer/usecases/assistant', () => ({
    AskAssistantSchema: jest.requireActual<typeof import('@/app-layer/usecases/assistant')>(
        '@/app-layer/usecases/assistant',
    ).AskAssistantSchema,
    streamAssistant: (...a: unknown[]) => mockTurn(...a),
}));

import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { NextRequest } from 'next/server';
import { encode } from 'next-auth/jwt';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import {
    __resetNotificationBusForTests,
    getNotificationSubscriberCount,
    publishNotificationEvent,
} from '@/lib/notifications/notification-bus';
import { __resetStreamCapacity, streamCapacitySnapshot } from '@/app-layer/ai/assistant/stream-capacity';
import { closeOpenRunStreams } from '@/lib/agentic/open-run-streams';
import { GET as openBell } from '@/app/api/t/[tenantSlug]/notifications/stream/route';
import { GET as openRun } from '@/app/api/t/[tenantSlug]/agent-runs/[id]/stream/route';
import { POST as ask } from '@/app/api/t/[tenantSlug]/assistant/stream/route';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(20_000);

const SUITE = randomUUID().slice(0, 8);
const T = `open-stream-${SUITE}`;
/** Workspaces whose organization holds PM, one for each way the assistant is withdrawn there. */
const PM_SPACES = ['role', 'optout', 'grant', 'switch', 'policy', 'more'].map((k) => `open-stream-pm-${k}-${SUITE}`);
const savedEnv = { pm: process.env.MODULE_PREVIEW_PM_TENANTS, open: process.env.AI_ASSISTANT_MODULE_ACCESS };
const MAX_BELL_STREAMS_PER_PERSON = 10;
/** Past how long one verdict stands for a burst of events. */
const PAST_ONE_VERDICT_MS = 6_000;

let userId = '';
let runId = '';
let agentId = '';
const aborts: AbortController[] = [];

async function signIn(): Promise<{ sessionId: string; cookie: string }> {
    const sessionId = randomUUID();
    await prisma.userSession.create({
        data: { sessionId, userId, tenantId: T, expiresAt: new Date(Date.now() + 24 * 60 * 60_000), lastActiveAt: new Date(Date.now() - 60 * 60_000) },
    });
    const { sessionVersion } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { sessionVersion: true } });
    const token = await encode({ token: { userId, userSessionId: sessionId, sessionVersion }, secret: process.env.AUTH_SECRET! });
    return { sessionId, cookie: `next-auth.session-token=${token}` };
}

async function mintKey(scopes: string[], agent: string | null = null): Promise<{ id: string; bearer: string }> {
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    const row = await prisma.tenantApiKey.create({
        data: { tenantId: T, name: `stream-${randomUUID().slice(0, 6)}`, keyPrefix, keyHash, scopes, createdById: userId, agentId: agent },
    });
    return { id: row.id, bearer: `Bearer ${plaintext}` };
}

function request(path: string, headers: Record<string, string>, body?: unknown, tenant = T): NextRequest {
    const ac = new AbortController();
    aborts.push(ac);
    return new NextRequest(`http://localhost/api/t/${tenant}/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: ac.signal,
    });
}

const later = () => jest.setSystemTime(Date.now() + PAST_ONE_VERDICT_MS);

/** Everything a stream says from now on, and whether it ended, after at most `ms`. */
function listen(res: Response): { text: () => string; ended: (ms?: number) => Promise<boolean>; says: (needle: string, ms?: number) => Promise<boolean> } {
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = '';
    let over = false;
    void (async () => {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            text += decoder.decode(value, { stream: true });
        }
        over = true;
    })().catch(() => { over = true; });
    const until = async (test: () => boolean, ms: number) => {
        for (let waited = 0; waited < ms && !test(); waited += 25) await new Promise((r) => setTimeout(r, 25));
        return test();
    };
    return {
        text: () => text,
        ended: (ms = 5_000) => until(() => over, ms),
        says: (needle, ms = 5_000) => until(() => text.includes(needle), ms),
    };
}

const bellEvent = (title: string) => ({
    id: randomUUID(), type: 'TASK_DUE', title, message: 'm', read: false, linkUrl: null, createdAt: new Date().toISOString(),
});

beforeAll(async () => {
    await prisma.tenant.create({ data: { id: T, name: T, slug: T } });
    const email = `open-stream@${SUITE}.test`;
    userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
    await prisma.tenantMembership.create({ data: { tenantId: T, userId, role: Role.ADMIN } });
    const ownerEmail = `open-stream-owner@${SUITE}.test`;
    const owner = await prisma.user.create({ data: { email: ownerEmail, emailHash: hashForLookup(ownerEmail) } });
    await prisma.tenantMembership.create({ data: { tenantId: T, userId: owner.id, role: Role.OWNER } });
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId: T, name: 'probe', riskTier: 'MINIMAL' } });
    agentId = (
        await prisma.registeredAgent.create({
            data: {
                tenantId: T, aiSystemId: aiSystem.id, name: 'stream-probe', autonomyLevel: 2, dataAccessScope: 'READ_TENANT_DATA',
                reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY', ownerUserId: userId, status: 'ACTIVE', riskTier: 'LOW',
                riskTierScoredAt: new Date(),
            },
        })
    ).id;
    process.env.MODULE_PREVIEW_PM_TENANTS = PM_SPACES.join(',');
    for (const id of PM_SPACES) {
        const organizationId = (await prisma.organization.create({ data: { name: id, slug: id, moduleGrants: { create: { module: 'PM' } } } })).id;
        await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId } });
        await prisma.tenantMembership.create({ data: { tenantId: id, userId, role: Role.READER } });
        await prisma.tenantMembership.create({ data: { tenantId: id, userId: owner.id, role: Role.OWNER } });
    }
});

beforeEach(async () => {
    jest.useFakeTimers({
        doNotFake: [
            'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate',
            'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
        ],
        now: Date.now(),
    });
    __resetNotificationBusForTests();
    __resetStreamCapacity();
    mockSession.mockResolvedValue({ userId, tenantId: T, email: '', role: 'ADMIN' });
    await prisma.tenant.update({ where: { id: T }, data: { deletedAt: null } });
    await prisma.tenantMembership.updateMany({ where: { tenantId: T, userId }, data: { status: 'ACTIVE', role: Role.ADMIN } });
    await prisma.registeredAgent.update({ where: { id: agentId }, data: { status: 'ACTIVE' } });
    runId = (
        await prisma.workflowRun.create({
            data: { tenantId: T, workflowKey: 'audit-prep', status: 'RUNNING', stepCount: 0, startedByUserId: userId },
        })
    ).id;
});

afterEach(() => {
    for (const ac of aborts.splice(0)) ac.abort();
    closeOpenRunStreams();
    jest.useRealTimers();
});

afterAll(async () => {
    for (const [name, value] of [['MODULE_PREVIEW_PM_TENANTS', savedEnv.pm], ['AI_ASSISTANT_MODULE_ACCESS', savedEnv.open]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const people = (await prisma.tenantMembership.findMany({ where: { tenantId: T }, select: { userId: true } })).map((m) => m.userId);
    const spaces = { in: PM_SPACES };
    const orgs = (await prisma.tenant.findMany({ where: { id: spaces }, select: { organizationId: true } })).map((t) => t.organizationId!);
    await deleteAuditRowsForTenants(prisma, PM_SPACES);
    await prisma.tenant.updateMany({ where: { id: spaces }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: spaces } });
    await prisma.tenant.deleteMany({ where: { id: spaces } });
    await deleteOrgAuditRowsForOrganizations(prisma, orgs);
    await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.workflowStep.deleteMany({ where: { tenantId: T } });
    await prisma.workflowRun.deleteMany({ where: { tenantId: T } });
    await prisma.tenantApiKey.deleteMany({ where: { tenantId: T } });
    await prisma.registeredAgent.deleteMany({ where: { tenantId: T } });
    await prisma.aiSystem.deleteMany({ where: { tenantId: T } });
    await prisma.userSession.deleteMany({ where: { userId: { in: people } } });
    await prisma.tenant.update({ where: { id: T }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
    await prisma.tenant.deleteMany({ where: { id: T } });
    await deleteAuditRowsForUsers(prisma, people);
    await prisma.user.deleteMany({ where: { id: { in: people } } });
    await prisma.$disconnect();
});

describe('the bell', () => {
    async function open() {
        const session = await signIn();
        const res = await openBell(request('notifications/stream', { cookie: session.cookie }), { params: Promise.resolve({ tenantSlug: T }) });
        expect(res.status).toBe(200);
        expect(getNotificationSubscriberCount()).toBe(1);
        return { ...session, heard: listen(res) };
    }

    it('delivers in order while the session stands, and does not mark the session active', async () => {
        const { sessionId, heard } = await open();
        const before = await prisma.userSession.findUniqueOrThrow({ where: { sessionId } });
        later();
        publishNotificationEvent(T, userId, bellEvent('first'));
        publishNotificationEvent(T, userId, bellEvent('second'));
        expect(await heard.says('second')).toBe(true);
        expect(heard.text().indexOf('first')).toBeLessThan(heard.text().indexOf('second'));
        // An open tab is not a person at work: the idle clock is the requests'.
        const after = await prisma.userSession.findUniqueOrThrow({ where: { sessionId } });
        expect(after.lastActiveAt.getTime()).toBe(before.lastActiveAt.getTime());
    });

    const endings: Array<[string, (sessionId: string) => Promise<unknown>]> = [
        ['the session is revoked', (sessionId) => prisma.userSession.update({ where: { sessionId }, data: { revokedAt: new Date() } })],
        ['the session expires', (sessionId) => prisma.userSession.update({ where: { sessionId }, data: { expiresAt: new Date(Date.now() - 1_000) } })],
        ['every session of the person is revoked', () => prisma.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } })],
        ['the membership is deactivated', () => prisma.tenantMembership.updateMany({ where: { tenantId: T, userId }, data: { status: 'DEACTIVATED' } })],
        ['the workspace is deleted', () => prisma.tenant.update({ where: { id: T }, data: { deletedAt: new Date() } })],
    ];
    it.each(endings)('ends without delivering once %s', async (_what, change) => {
        const { sessionId, heard } = await open();
        await change(sessionId);
        later();
        publishNotificationEvent(T, userId, bellEvent('after the change'));
        expect(await heard.ended()).toBe(true);
        expect(heard.text()).not.toContain('after the change');
        expect(getNotificationSubscriberCount()).toBe(0);
    });

    it('is a person\'s: an API key is answered 403 and subscribes nothing', async () => {
        const key = await mintKey(['*']);
        const res = await openBell(request('notifications/stream', { authorization: key.bearer }), {
            params: Promise.resolve({ tenantSlug: T }),
        });
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ error: { code: 'FORBIDDEN', details: { reason: 'NOT_A_PERSON' } } });
        expect(getNotificationSubscriberCount()).toBe(0);
    });

    it('holds a bounded number of streams per person', async () => {
        const session = await signIn();
        const open = () =>
            openBell(request('notifications/stream', { cookie: session.cookie }), { params: Promise.resolve({ tenantSlug: T }) });
        for (let i = 0; i < MAX_BELL_STREAMS_PER_PERSON; i += 1) expect((await open()).status).toBe(200);
        const over = await open();
        expect(over.status).toBe(429);
        expect(await over.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
        expect(getNotificationSubscriberCount()).toBe(MAX_BELL_STREAMS_PER_PERSON);
    });
});

describe('the live tail of an agent run', () => {
    const addStep = (seq: number) =>
        prisma.workflowStep.create({ data: { runId, tenantId: T, seq, kind: 'READ', status: 'DONE', toolCalled: `tool_${seq}` } });
    const open = async (headers: Record<string, string>) => {
        const res = await openRun(request(`agent-runs/${runId}/stream`, headers), { params: Promise.resolve({ tenantSlug: T, id: runId }) });
        expect(res.status).toBe(200);
        return listen(res);
    };

    it('delivers a new step while the session stands', async () => {
        const heard = await open({ cookie: (await signIn()).cookie });
        later();
        await addStep(0);
        expect(await heard.says('tool_0')).toBe(true);
    });

    it('ends without delivering once the session is revoked', async () => {
        const session = await signIn();
        const heard = await open({ cookie: session.cookie });
        await prisma.userSession.update({ where: { sessionId: session.sessionId }, data: { revokedAt: new Date() } });
        later();
        await addStep(0);
        expect(await heard.ended()).toBe(true);
        expect(heard.text()).not.toContain('tool_0');
        expect(heard.text()).toContain('"reason":"access"');
    });

    it('ends once the person no longer holds a permission the route asks for', async () => {
        const heard = await open({ cookie: (await signIn()).cookie });
        await prisma.tenantMembership.updateMany({ where: { tenantId: T, userId }, data: { role: Role.READER } });
        later();
        await addStep(0);
        expect(await heard.ended()).toBe(true);
        expect(heard.text()).not.toContain('tool_0');
    });

    it('ends once the API key that opened it is revoked', async () => {
        const key = await mintKey(['*']);
        const heard = await open({ authorization: key.bearer });
        await prisma.tenantApiKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
        later();
        await addStep(0);
        expect(await heard.ended()).toBe(true);
        expect(heard.text()).not.toContain('tool_0');
    });

    it('ends once the agent the key speaks for is suspended', async () => {
        const key = await mintKey(['*'], agentId);
        const heard = await open({ authorization: key.bearer });
        await prisma.registeredAgent.update({ where: { id: agentId }, data: { status: 'SUSPENDED' } });
        later();
        await addStep(0);
        expect(await heard.ended()).toBe(true);
        expect(heard.text()).not.toContain('tool_0');
    });
});

describe('an assistant turn', () => {
    const open = async (cookie: string) => {
        const res = await ask(request('assistant/stream', { cookie }, { question: 'how many open findings?' }), {
            params: Promise.resolve({ tenantSlug: T }),
        });
        expect(res.status).toBe(200);
        return listen(res);
    };

    it('answers while the session stands', async () => {
        mockTurn.mockImplementation(async (_ctx: unknown, _input: unknown, { emit }: { emit: Emit }) => {
            later();
            emit({ type: 'answer', text: 'Three open findings.' });
            emit({ type: 'done', truncatedAny: false });
        });
        const heard = await open((await signIn()).cookie);
        expect(await heard.ended()).toBe(true);
        expect(heard.text()).toContain('Three open findings.');
        expect(heard.text()).toContain('"done"');
    });

    it('is cut with a reason, and its model call aborted, once the session is revoked', async () => {
        const session = await signIn();
        let signal: AbortSignal | undefined;
        mockTurn.mockImplementation(async (_ctx: unknown, _input: unknown, opts: { emit: Emit; signal: AbortSignal }) => {
            signal = opts.signal;
            await prisma.userSession.update({ where: { sessionId: session.sessionId }, data: { revokedAt: new Date() } });
            later();
            opts.emit({ type: 'answer', text: 'Three open findings.' });
            opts.emit({ type: 'done', truncatedAny: false });
        });
        const heard = await open(session.cookie);
        expect(await heard.ended()).toBe(true);
        expect(heard.text()).not.toContain('Three open findings.');
        expect(heard.text()).toContain('"refusal"');
        expect(heard.text().match(/"done"/g)).toHaveLength(1);
        expect(signal?.aborted).toBe(true);
        expect(streamCapacitySnapshot().total).toBe(0);
    });

    // What the turn may read and propose was decided when it began (Islestone
    // module 6.4d), so it goes on only while the person still has all of that.
    const answersAfter = (change: () => Promise<unknown>) =>
        mockTurn.mockImplementation(async (_ctx: unknown, _input: unknown, { emit }: { emit: Emit }) => {
            await change();
            later();
            emit({ type: 'answer', text: 'Three open findings.' });
            emit({ type: 'done', truncatedAny: false });
        });

    it('is cut once the role that opened it may no longer write, though it still opens the controls', async () => {
        answersAfter(() => prisma.tenantMembership.updateMany({ where: { tenantId: T, userId }, data: { role: Role.READER } }));
        const heard = await open((await signIn()).cookie);
        expect(await heard.ended()).toBe(true);
        expect(heard.text()).not.toContain('Three open findings.');
        expect(heard.text()).toContain('"ACCESS_CHANGED"');
    });

    describe('opened by the role in the PM module', () => {
        const pmRole = (tenantId: string, role: string) =>
            prisma.tenantModuleRole.upsert({
                where: { tenantId_userId_module: { tenantId, userId, module: 'PM' } },
                create: { tenantId, userId, module: 'PM', role },
                update: { role },
            });
        const orgOf = async (id: string) => (await prisma.tenant.findUniqueOrThrow({ where: { id }, select: { organizationId: true } })).organizationId!;
        /** Opens a turn in a workspace as a Reader of inflect who writes in PM, or in the given role, and lets `change` happen in it. */
        async function heardAfter(key: string, change: (tenant: string) => Promise<unknown>, role: Role = Role.READER) {
            const tenant = PM_SPACES.find((id) => id.includes(`-${key}-`))!;
            process.env.AI_ASSISTANT_MODULE_ACCESS = '1';
            await prisma.tenantMembership.updateMany({ where: { tenantId: tenant, userId }, data: { role } });
            await pmRole(tenant, 'MEMBER');
            answersAfter(() => change(tenant));
            const { cookie } = await signIn();
            const res = await ask(request('assistant/stream', { cookie }, { question: 'what is late?' }, tenant), { params: Promise.resolve({ tenantSlug: tenant }) });
            expect(res.status).toBe(200);
            const heard = listen(res);
            expect(await heard.ended()).toBe(true);
            return heard.text();
        }

        it.each<[string, string, (tenant: string) => Promise<unknown>]>([
            ['that role is lowered to one that may only look', 'role', (t) => pmRole(t, 'VIEWER')],
            ['the workspace switches the module off', 'optout', (t) => prisma.tenantModuleOptOut.create({ data: { tenantId: t, module: 'PM' } })],
            ['the organization loses the module', 'grant', async (t) => prisma.organizationModuleGrant.updateMany({ where: { organizationId: await orgOf(t) }, data: { revokedAt: new Date() } })],
            ['the deployment closes it to modules', 'switch', async () => { process.env.AI_ASSISTANT_MODULE_ACCESS = '0'; }],
        ])('is cut once %s', async (_what, key, change) => {
            const text = await heardAfter(key, change);
            expect(text).not.toContain('Three open findings.');
            expect(text).toContain('"ACCESS_CHANGED"');
        });

        it('is cut once the organization leaves the compliance product, for an Editor who keeps the module', async () => {
            const leave = async (t: string) => prisma.organization.update({ where: { id: await orgOf(t) }, data: { modulePolicy: 'EXPLICIT' } });
            const text = await heardAfter('policy', leave, Role.EDITOR);
            expect(text).not.toContain('Three open findings.');
            expect(text).toContain('"ACCESS_CHANGED"');
            // And the next one opens, about the module alone.
            expect(await heardAfter('policy', async () => undefined, Role.EDITOR)).toContain('Three open findings.');
        });

        it('goes on when nothing changes, and when the person is given more', async () => {
            expect(await heardAfter('more', async () => undefined)).toContain('Three open findings.');
            const more = (t: string) => prisma.tenantMembership.updateMany({ where: { tenantId: t, userId }, data: { role: Role.EDITOR } });
            expect(await heardAfter('more', more)).toContain('Three open findings.');
        });
    });
});
