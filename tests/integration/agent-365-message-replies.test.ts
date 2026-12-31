/**
 * Microsoft Agent 365, Step 6c (#6341): the reply a Teams or Outlook message
 * gets, on real rows, over a faux Entra and a faux Bot Framework (a mocked
 * `safeFetch`).
 *
 * Held here, each by an owner decision of 2026-12-13:
 *   - THE DATABASE QUEUES IT: a refused message is one REFUSAL reply; a
 *     message's run settling is one ANSWER reply, also when the run settled
 *     before the decision named it; never two for one message.
 *   - BUILT SWITCHED OFF: while `AGENT365_REPLIES_ACTIVE` is false every reply
 *     settles HELD and nothing is requested from anybody.
 *   - THE ANSWER IS SCANNED: a run answer carrying a secret's shape is replaced
 *     by a sentence, and the secret is in no request.
 *   - WHERE IT GOES: the stored service URL, on an allowed host only; another
 *     host is REFUSED and nothing is sent to it.
 * And: a stale reply expires; an identity no longer ACTIVE cancels; a 503
 * retries and then fails; a 401 is refused; the workspace's language is used;
 * one tenant's sweep never reads another's rows.
 */
const mockSafeFetch = jest.fn<Promise<Response>, [string, RequestInit | undefined]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => mockSafeFetch(url, init),
}));
let mockRepliesActive = false;
jest.mock('@/app-layer/integrations/providers/microsoft-agent-365/reply-activation', () => ({
    get AGENT365_REPLIES_ACTIVE() {
        return mockRepliesActive;
    },
    agent365RepliesActive: () => mockRepliesActive,
}));

import { MembershipStatus, PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { sealTenantSecret } from '@/lib/security/tenant-sealed';
import { createRegisteredAgent } from '@/app-layer/usecases/agent-registry';
import { MAX_ATTEMPTS, REPLY_MAX_AGE_MS, sendDueAgent365Replies } from '@/app-layer/usecases/agent-365-message-replies';
import { BOT_FRAMEWORK_AUDIENCE } from '@/app-layer/integrations/providers/microsoft-agent-365/bot-framework-reply';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T1 = `a3r-one-${SUITE}`;
const T2 = `a3r-two-${SUITE}`;
const TENANTS = [T1, T2];

const ENTRA_TENANT = '11111111-2222-4333-8444-555555555555';
const BLUEPRINT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const AGENT_APP = '77777777-2222-4333-8444-555555555555';
const SERVICE_URL = 'https://smba.trafficmanager.net/emea/';
const SECRET_SHAPE = 'sk-ant-api03-' + 'A'.repeat(48); // pragma: allowlist secret — a synthetic key shape

interface Seeded { ownerUserId: string; agentId: string; identityId: string }
const seeded: Record<string, Seeded> = {};
const emailOf = (t: string) => `owner@${t}.test`;
const ctxFor = (t: string): RequestContext =>
    makeRequestContext('OWNER', { tenantId: t, tenantSlug: t, userId: seeded[t].ownerUserId });

// ── The faux Entra + Bot Framework ─────────────────────────────────────────
function jwt(claims: Record<string, unknown>): string {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${enc({ alg: 'RS256' })}.${enc(claims)}.sig`;
}
function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
let replyAnswer: { status: number } = { status: 201 };
const sent: { url: string; auth: string; body: Record<string, unknown> }[] = [];
const tokenScopes: string[] = [];
mockSafeFetch.mockImplementation(async (url, init) => {
    if (url.startsWith('https://login.microsoftonline.com/')) {
        const form = new URLSearchParams(String(init?.body));
        tokenScopes.push(form.get('scope') ?? '');
        return form.get('client_assertion')
            ? json(200, { access_token: jwt({ aud: BOT_FRAMEWORK_AUDIENCE, appid: AGENT_APP, tid: ENTRA_TENANT }) })
            : json(200, { access_token: 'first-hop' });
    }
    if (url.startsWith('https://smba.trafficmanager.net/')) {
        const headers = new Headers(init?.headers);
        sent.push({ url, auth: headers.get('authorization') ?? '', body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        return json(replyAnswer.status, { id: 'reply-1' });
    }
    throw new Error(`unexpected request ${url}`);
});

// ── Seed ────────────────────────────────────────────────────────────────────
async function seedTenant(t: string): Promise<void> {
    await createTenantWithDek({ id: t, name: t, slug: t });
    const owner = await prisma.user.create({ data: { email: emailOf(t), emailHash: hashForLookup(emailOf(t)) } });
    await prisma.tenantMembership.create({ data: { tenantId: t, userId: owner.id, role: Role.OWNER, status: MembershipStatus.ACTIVE } });
    seeded[t] = { ownerUserId: owner.id } as Seeded;
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId: t, name: `Host ${t}`, ownerUserId: owner.id } });
    const agent = await createRegisteredAgent(ctxFor(t), {
        aiSystemId: aiSystem.id,
        name: `Assistant ${t}`,
        autonomyLevel: 2,
        dataAccessScope: 'READ_TENANT_DATA',
        reversibility: 'COMPENSABLE',
        provenance: 'FIRST_PARTY',
        ownerUserId: owner.id,
    });
    const connection = await prisma.integrationConnection.create({
        data: {
            tenantId: t,
            provider: 'microsoft-agent-365',
            name: 'Agent 365',
            isEnabled: true,
            configJson: { tenantId: ENTRA_TENANT, clientId: BLUEPRINT },
            secretEncrypted: await sealTenantSecret(t, JSON.stringify({ clientSecret: 'fixture' })), // pragma: allowlist secret — a fixture
        },
    });
    const identity = await prisma.agentEntraIdentity.create({
        data: {
            tenantId: t,
            registeredAgentId: agent.id,
            connectionId: connection.id,
            state: 'ACTIVE',
            entraTenantId: ENTRA_TENANT,
            blueprintAppId: BLUEPRINT,
            entraObjectId: randomUUID(),
            entraAppId: AGENT_APP,
            sponsorObjectId: randomUUID(),
            registeredByUserId: owner.id,
            registeredAt: new Date(),
        },
    });
    Object.assign(seeded[t], { agentId: agent.id, identityId: identity.id });
}

async function clearOwnRows(): Promise<void> {
    const t = { tenantId: { in: TENANTS } };
    await prisma.agent365MessageReply.deleteMany({ where: t });
    await prisma.agent365Message.deleteMany({ where: t });
    await prisma.agent365TelemetryExport.deleteMany({ where: t });
    await prisma.agentProposal.deleteMany({ where: t });
    await prisma.workflowRun.deleteMany({ where: t });
    await prisma.agentEntraIdentity.deleteMany({ where: t });
    await prisma.integrationConnection.deleteMany({ where: t });
    await prisma.registeredAgent.deleteMany({ where: t });
    await prisma.aiSystem.deleteMany({ where: t });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "AiDecisionLog" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.user.deleteMany({ where: { emailHash: { in: TENANTS.map((x) => hashForLookup(emailOf(x))) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
}

const previousAppUrl = process.env.APP_URL;
beforeAll(async () => {
    process.env.APP_URL = 'https://app.example.test/';
    await clearOwnRows();
    for (const t of TENANTS) await seedTenant(t);
});
afterAll(async () => {
    if (previousAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previousAppUrl;
    await clearOwnRows();
    await prisma.$disconnect();
});
beforeEach(async () => {
    mockRepliesActive = false;
    replyAnswer = { status: 201 };
    sent.length = 0;
    tokenScopes.length = 0;
    mockSafeFetch.mockClear();
    // Each case starts with an empty outbox: earlier cases' rows are settled
    // or not, and must not be taken by this case's sweep.
    await prisma.agent365MessageReply.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { defaultLocale: 'en' } });
});

// ── Messages and runs ───────────────────────────────────────────────────────
async function receivedMessage(t: string, opts: { serviceUrl?: string } = {}): Promise<string> {
    const m = await prisma.agent365Message.create({
        data: {
            tenantId: t,
            identityId: seeded[t].identityId,
            channel: 'TEAMS',
            activityId: `act-${randomUUID()}`,
            conversationId: `a:conv-${randomUUID()}`,
            serviceUrl: opts.serviceUrl ?? SERVICE_URL,
            outcome: 'RECEIVED',
        },
    });
    return m.id;
}
/**
 * Waits until a reply queued just now is due. The database rounds
 * `nextAttemptAt` UP to the millisecond and `new Date()` is cut DOWN to it, so
 * a sweep that starts within the same millisecond does not see the reply yet.
 */
const untilDue = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
async function refusedMessage(t: string, outcome = 'REFUSED_NOT_A_MEMBER', opts: { serviceUrl?: string } = {}): Promise<string> {
    const id = await receivedMessage(t, opts);
    const userId = outcome === 'REFUSED_NOT_A_MEMBER' ? null : seeded[t].ownerUserId;
    await prisma.agent365Message.update({ where: { id }, data: { outcome, userId } });
    await untilDue();
    return id;
}
async function startedRun(t: string): Promise<{ messageId: string; runId: string }> {
    const run = await prisma.workflowRun.create({
        data: { tenantId: t, workflowKey: 'agent-profile:p@v1:message', status: 'RUNNING', agentId: seeded[t].agentId, startedByUserId: seeded[t].ownerUserId },
    });
    const messageId = await receivedMessage(t);
    await prisma.agent365Message.update({ where: { id: messageId }, data: { outcome: 'STARTED', userId: seeded[t].ownerUserId, runId: run.id } });
    return { messageId, runId: run.id };
}
async function settle(t: string, runId: string, status: 'COMPLETED' | 'FAILED', answer?: string): Promise<void> {
    if (answer) {
        await prisma.aiDecisionLog.create({
            data: {
                tenantId: t,
                feature: 'agentic-run:message',
                provider: 'anthropic',
                model: 'claude-opus-5-5',
                inputDigest: 'd'.repeat(64),
                outputSummary: answer,
                sessionRef: runId,
            },
        });
    }
    await prisma.workflowRun.update({ where: { id: runId }, data: { status } });
    await untilDue();
}
const replyOf = (messageId: string) => prisma.agent365MessageReply.findFirst({ where: { messageId } });

describe('the database queues one reply per message', () => {
    it('a refused message is one REFUSAL reply', async () => {
        const id = await refusedMessage(T1);
        const reply = await replyOf(id);
        expect(reply).toMatchObject({ kind: 'REFUSAL', status: 'PENDING', tenantId: T1 });
    });

    it('a started message is answered when its run settles, once', async () => {
        const { messageId, runId } = await startedRun(T1);
        expect(await replyOf(messageId)).toBeNull();
        await settle(T1, runId, 'COMPLETED', 'Two controls lack evidence.');
        expect(await replyOf(messageId)).toMatchObject({ kind: 'ANSWER', status: 'PENDING' });
        // A second terminal write queues nothing more.
        await prisma.workflowRun.update({ where: { id: runId }, data: { status: 'FAILED' } });
        expect(await prisma.agent365MessageReply.count({ where: { messageId } })).toBe(1);
    });

    it('a run that settled before the decision named it is answered at the decision', async () => {
        const run = await prisma.workflowRun.create({
            data: { tenantId: T1, workflowKey: 'agent-profile:p@v1:message', status: 'COMPLETED', agentId: seeded[T1].agentId },
        });
        const messageId = await receivedMessage(T1);
        await prisma.agent365Message.update({ where: { id: messageId }, data: { outcome: 'STARTED', userId: seeded[T1].ownerUserId, runId: run.id } });
        expect(await replyOf(messageId)).toMatchObject({ kind: 'ANSWER', status: 'PENDING' });
    });

    it('a run no message started queues nothing', async () => {
        const run = await prisma.workflowRun.create({
            data: { tenantId: T1, workflowKey: 'posture-review', status: 'RUNNING', agentId: seeded[T1].agentId },
        });
        await prisma.workflowRun.update({ where: { id: run.id }, data: { status: 'COMPLETED' } });
        expect(await prisma.agent365MessageReply.count({ where: { tenantId: T1 } })).toBe(0);
    });
});

describe('built switched off', () => {
    it('settles every reply HELD and asks nobody for anything', async () => {
        const id = await refusedMessage(T1);
        const result = await sendDueAgent365Replies({ tenantId: T1 });
        expect(result).toMatchObject({ due: 1, sent: 0, settledOther: 1 });
        expect(await replyOf(id)).toMatchObject({ status: 'HELD', outcomeReason: 'REPLIES_NOT_ACTIVE' });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });
});

describe('switched on', () => {
    beforeEach(() => {
        mockRepliesActive = true;
    });

    it('a refusal is one fixed sentence, sent to the stored conversation with the agent identity\'s Bot Framework token', async () => {
        const id = await refusedMessage(T1);
        const message = await prisma.agent365Message.findUniqueOrThrow({ where: { id } });
        await sendDueAgent365Replies({ tenantId: T1 });
        expect(await replyOf(id)).toMatchObject({ status: 'SENT', outcomeReason: null });
        expect(tokenScopes).toEqual(['api://AzureADTokenExchange/.default', 'https://api.botframework.com/.default']);
        expect(sent).toHaveLength(1);
        expect(sent[0].url).toBe(
            `https://smba.trafficmanager.net/emea/v3/conversations/${encodeURIComponent(message.conversationId)}/activities/${encodeURIComponent(message.activityId)}`,
        );
        expect(sent[0].auth).toMatch(/^Bearer /);
        expect(sent[0].body).toEqual({
            type: 'message',
            textFormat: 'plain',
            text: 'This agent answers members of its Inflect workspace only.',
            replyToId: message.activityId,
        });
    });

    it('an answer carries the run\'s answer, the proposals still waiting and the run\'s link', async () => {
        const { messageId, runId } = await startedRun(T1);
        await prisma.agentProposal.create({ data: { tenantId: T1, runId, kind: 'RISK', payloadJson: '{}', status: 'PENDING' } });
        await prisma.agentProposal.create({ data: { tenantId: T1, runId, kind: 'RISK', payloadJson: '{}', status: 'PENDING' } });
        await settle(T1, runId, 'COMPLETED', 'Two controls lack evidence.');
        await sendDueAgent365Replies({ tenantId: T1 });
        expect(await replyOf(messageId)).toMatchObject({ status: 'SENT' });
        expect(sent[0].body.text).toBe(
            'Two controls lack evidence.\n\n'
            + '2 proposed changes are waiting for review in Inflect. Nothing has been changed until someone approves it.\n\n'
            + `Open the run: https://app.example.test/t/${T1}/agents/runs/${runId}`,
        );
    });

    it('an answer the egress scan flags is replaced by a sentence, and the secret goes nowhere', async () => {
        const { messageId, runId } = await startedRun(T1);
        await settle(T1, runId, 'COMPLETED', `The key is ${SECRET_SHAPE}`);
        await sendDueAgent365Replies({ tenantId: T1 });
        expect(await replyOf(messageId)).toMatchObject({ status: 'SENT' });
        const text = String(sent[0].body.text);
        expect(text).toContain('The answer was held back by Inflect’s outbound check.');
        expect(JSON.stringify(mockSafeFetch.mock.calls)).not.toContain(SECRET_SHAPE);
    });

    it('a run that did not finish says so', async () => {
        const { messageId, runId } = await startedRun(T1);
        await settle(T1, runId, 'FAILED');
        await sendDueAgent365Replies({ tenantId: T1 });
        expect(await replyOf(messageId)).toMatchObject({ status: 'SENT' });
        expect(String(sent[0].body.text).startsWith('The run did not finish.')).toBe(true);
    });

    it('is written in the workspace\'s language', async () => {
        await prisma.tenant.update({ where: { id: T1 }, data: { defaultLocale: 'bg' } });
        await refusedMessage(T1, 'REFUSED_TRIGGER_NOT_ALLOWED');
        await sendDueAgent365Replies({ tenantId: T1 });
        expect(sent[0].body.text).toBe('Този агент не приема заявки чрез съобщение.');
    });

    it('a host off the list is REFUSED and nothing is sent to it', async () => {
        const id = await refusedMessage(T1, 'REFUSED_NOT_A_MEMBER', { serviceUrl: 'https://attacker.example/' });
        await sendDueAgent365Replies({ tenantId: T1 });
        expect(await replyOf(id)).toMatchObject({ status: 'REFUSED', outcomeReason: 'SERVICE_HOST_NOT_ALLOWED' });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });

    it('a reply older than the limit expires', async () => {
        const id = await refusedMessage(T1);
        await sendDueAgent365Replies({ tenantId: T1, now: new Date(Date.now() + REPLY_MAX_AGE_MS + 60_000) });
        expect(await replyOf(id)).toMatchObject({ status: 'EXPIRED', outcomeReason: 'TOO_LATE' });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });

    it('an identity no longer ACTIVE cancels it', async () => {
        const id = await refusedMessage(T1);
        await prisma.agentEntraIdentity.update({ where: { id: seeded[T1].identityId }, data: { state: 'DISABLED', disabledAt: new Date() } });
        try {
            await sendDueAgent365Replies({ tenantId: T1 });
            expect(await replyOf(id)).toMatchObject({ status: 'CANCELLED', outcomeReason: 'IDENTITY_NOT_ACTIVE' });
            expect(mockSafeFetch).not.toHaveBeenCalled();
        } finally {
            await prisma.agentEntraIdentity.update({ where: { id: seeded[T1].identityId }, data: { state: 'ACTIVE', disabledAt: null } });
        }
    });

    it('a 503 retries with back-off and fails after the last attempt', async () => {
        replyAnswer = { status: 503 };
        const id = await refusedMessage(T1);
        for (let i = 0; i < MAX_ATTEMPTS; i++) {
            await sendDueAgent365Replies({ tenantId: T1 });
            // Skip the back-off wait rather than the clock, so the reply stays young.
            await prisma.agent365MessageReply.updateMany({ where: { messageId: id, status: 'PENDING' }, data: { nextAttemptAt: new Date(0) } });
        }
        expect(await replyOf(id)).toMatchObject({ status: 'FAILED', outcomeReason: 'SERVICE_UNAVAILABLE', attempts: MAX_ATTEMPTS });
        expect(sent).toHaveLength(MAX_ATTEMPTS);
    });

    it('a 401 is refused, not retried', async () => {
        replyAnswer = { status: 401 };
        const id = await refusedMessage(T1);
        await sendDueAgent365Replies({ tenantId: T1 });
        expect(await replyOf(id)).toMatchObject({ status: 'REFUSED', outcomeReason: 'BOT_FRAMEWORK_REFUSED_CREDENTIAL' });
    });

    it('two sweeps never send one reply twice', async () => {
        const id = await refusedMessage(T1);
        await Promise.all([sendDueAgent365Replies({ tenantId: T1 }), sendDueAgent365Replies({ tenantId: T1 })]);
        expect(await replyOf(id)).toMatchObject({ status: 'SENT', attempts: 1 });
        expect(sent).toHaveLength(1);
    });

    it('one tenant\'s sweep never reads another\'s rows', async () => {
        const mine = await refusedMessage(T1);
        const theirs = await refusedMessage(T2);
        await sendDueAgent365Replies({ tenantId: T1 });
        expect(await replyOf(mine)).toMatchObject({ status: 'SENT' });
        expect(await replyOf(theirs)).toMatchObject({ status: 'PENDING', attempts: 0 });
    });
});

describe('the table', () => {
    it('only the triggers write a reply: the application role cannot insert one', async () => {
        const id = await receivedMessage(T2);
        await expect(
            prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
                await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, T2);
                await tx.$executeRawUnsafe(
                    `INSERT INTO "Agent365MessageReply" ("id", "tenantId", "messageId", "kind") VALUES ($1, $2, $3, 'ANSWER')`,
                    `x-${randomUUID()}`, T2, id,
                );
            }),
        ).rejects.toThrow(/permission denied/);
    });
});
