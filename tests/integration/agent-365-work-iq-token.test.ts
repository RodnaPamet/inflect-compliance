/**
 * Microsoft Agent 365, Step 5a: a member's Microsoft sign-in for Work IQ, on
 * real rows, with Entra's token endpoint faked.
 *
 * Owner decisions of 2026-12-13, each held here:
 *   - RUN ONLY: the token is staged until the member's next run claims it,
 *     ERASED when that run settles (by trigger, whatever writes the status),
 *     never refreshed. An expired token is never claimed and is swept.
 *   - THEIR OWN ACCOUNT: the token's object id must equal the member's account
 *     in the blueprint tenant's directory sync. Any other account stores
 *     nothing, and the failure is audited with its code.
 *   - A PERSON: an API key, an agent and a job cannot connect.
 * And: the token is encrypted at rest; one tenant never sees another's; a
 * reconnect replaces the staged token; a disconnect leaves a claimed one with
 * its run.
 */
const mockSafeFetch = jest.fn<Promise<Response>, [string, RequestInit | undefined]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => mockSafeFetch(url, init),
}));

import { MembershipStatus, PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { sealTenantSecret } from '@/lib/security/tenant-sealed';
import { runInTenantContext } from '@/lib/db-context';
import {
    claimWorkIqAtAdmission,
    claimWorkIqTokenForRun,
    completeWorkIqConsent,
    deleteExpiredWorkIqTokens,
    disconnectWorkIq,
    getWorkIqStatus,
    readWorkIqTokenForRun,
    startWorkIqConsent,
    workIqTokenForRun,
} from '@/app-layer/usecases/agent-365-work-iq';
import { createRegisteredAgent } from '@/app-layer/usecases/agent-registry';
import type { RequestContext } from '@/app-layer/types';
import { resolveGrantedExternalTools } from '@/app-layer/usecases/external-mcp-tools';
import { WORK_IQ_MCP_URL } from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-server';
import { externalToolName } from '@/lib/mcp/external-tool-name';
import { hashToolManifest } from '@/lib/mcp/tool-manifest';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T1 = `wiq-one-${SUITE}`;
const T2 = `wiq-two-${SUITE}`;
const TENANTS = [T1, T2];
const ENTRA_TENANT = '11111111-2222-4333-8444-555555555555';
const BLUEPRINT = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const CLIENT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OWN_OID = '0f0f0f0f-1111-4222-8333-444444444444';
const OTHER_OID = '0e0e0e0e-1111-4222-8333-444444444444';

interface Seeded { userId: string; connectionId: string }
const seeded: Record<string, Seeded> = {};
const emailOf = (t: string) => `member@${t}.test`;
const ctxFor = (t: string, role = 'EDITOR', over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(role, { tenantId: t, tenantSlug: t, userId: seeded[t].userId, ...over });

function jwt(oid: string, tid = ENTRA_TENANT): string {
    const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b({ alg: 'RS256' })}.${b({ aud: BLUEPRINT, tid, oid, scp: 'access_agent', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
}
function entraAnswers(oid: string): string {
    const token = jwt(oid);
    mockSafeFetch.mockImplementation(async () =>
        new Response(JSON.stringify({ access_token: token, expires_in: 3600, refresh_token: 'never-kept' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        }),
    );
    return token;
}
const callback = (t: string, over: Partial<RequestContext> = {}) =>
    completeWorkIqConsent(ctxFor(t, 'EDITOR', over), {
        code: 'code',
        codeVerifier: 'v'.repeat(43),
        redirectUri: 'https://app.example/api/integrations/agent-365/work-iq/callback',
    });

async function seedTenant(t: string): Promise<void> {
    await createTenantWithDek({ id: t, name: t, slug: t });
    const user = await prisma.user.create({ data: { email: emailOf(t), emailHash: hashForLookup(emailOf(t)) } });
    await prisma.tenantMembership.create({ data: { tenantId: t, userId: user.id, role: Role.EDITOR, status: MembershipStatus.ACTIVE } });
    const a365 = await prisma.integrationConnection.create({
        data: {
            tenantId: t,
            provider: 'microsoft-agent-365',
            name: 'Agent 365',
            isEnabled: true,
            configJson: { tenantId: ENTRA_TENANT, clientId: BLUEPRINT, workIqClientId: CLIENT },
            secretEncrypted: await sealTenantSecret(
                t,
                JSON.stringify({ clientSecret: 'fixture', workIqClientSecret: 'fixture-2' }), // pragma: allowlist secret — a fixture
            ),
        },
    });
    const directory = await prisma.integrationConnection.create({
        data: { tenantId: t, provider: 'entra-id', name: 'Entra', isEnabled: true, configJson: { tenantId: ENTRA_TENANT, clientId: BLUEPRINT } },
    });
    await prisma.connectedIdentityAccount.create({
        data: { tenantId: t, provider: 'entra-id', connectionId: directory.id, externalUserId: OWN_OID, email: emailOf(t), syncedAt: new Date() },
    });
    seeded[t] = { userId: user.id, connectionId: a365.id };
}

async function clearOwnRows(): Promise<void> {
    const t = { tenantId: { in: TENANTS } };
    await prisma.agent365WorkIqToken.deleteMany({ where: t });
    await prisma.workflowRun.deleteMany({ where: t });
    await prisma.mcpToolManifestPin.deleteMany({ where: t });
    await prisma.registeredAgentTool.deleteMany({ where: t });
    await prisma.agentEntraIdentity.deleteMany({ where: t });
    await prisma.registeredAgent.deleteMany({ where: t });
    await prisma.aiSystemRequirementLink.deleteMany({ where: t });
    await prisma.aiSystem.deleteMany({ where: t });
    await prisma.connectedIdentityAccount.deleteMany({ where: t });
    await prisma.integrationConnection.deleteMany({ where: t });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.user.deleteMany({ where: { emailHash: { in: TENANTS.map((x) => hashForLookup(emailOf(x))) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
}

beforeAll(async () => {
    await clearOwnRows();
    for (const t of TENANTS) await seedTenant(t);
});
afterEach(async () => {
    mockSafeFetch.mockReset();
    await prisma.agent365WorkIqToken.deleteMany({ where: { tenantId: { in: TENANTS } } });
});
afterAll(async () => {
    await clearOwnRows();
    await prisma.$disconnect();
});

const reasonOf = async (p: Promise<unknown>): Promise<string | undefined> => {
    try {
        await p;
        return undefined;
    } catch (err) {
        return ((err as { details?: { reason?: string } }).details?.reason) ?? (err as Error).name;
    }
};
const runFor = (t: string) =>
    prisma.workflowRun.create({ data: { tenantId: t, workflowKey: 'posture-review', status: 'RUNNING' } });
const tokensOf = (t: string) => prisma.agent365WorkIqToken.findMany({ where: { tenantId: t } });
const auditActions = async (t: string) =>
    (await prisma.auditLog.findMany({ where: { tenantId: t, action: { startsWith: 'AGENT365_WORK_IQ' } }, orderBy: { createdAt: 'asc' } })).map(
        (r) => ({ action: r.action, after: (r.detailsJson as { after?: unknown } | null)?.after }),
    );

// ═════════════════════════════════════════════════════════════════════

describe('connecting Microsoft for Work IQ', () => {
    it('is available with the sign-in app configured, and builds the URL for the customer app', async () => {
        expect(await getWorkIqStatus(ctxFor(T1))).toEqual({ availability: 'AVAILABLE', staged: null, mayConnect: true });
        const { authorizeUrl } = await startWorkIqConsent(ctxFor(T1), {
            redirectUri: 'https://app.example/cb',
            state: 's',
            codeChallenge: 'c',
        });
        const url = new URL(authorizeUrl);
        expect(url.pathname).toBe(`/${ENTRA_TENANT}/oauth2/v2.0/authorize`);
        expect(url.searchParams.get('client_id')).toBe(CLIENT);
        expect(url.searchParams.get('scope')).toBe(`api://${BLUEPRINT}/access_agent`);
    });

    it('stages the member\'s own token, encrypted, without the refresh token', async () => {
        const token = entraAnswers(OWN_OID);
        expect(await callback(T1)).toBe('connected');
        const [row] = await tokensOf(T1);
        expect(row).toMatchObject({ userId: seeded[T1].userId, connectionId: seeded[T1].connectionId, entraObjectId: OWN_OID, runId: null });
        // Raw read: what the database holds is ciphertext, never the token.
        const raw = await prisma.$queryRawUnsafe<Array<{ tokenEncrypted: string }>>(
            `SELECT "tokenEncrypted" FROM "Agent365WorkIqToken" WHERE id = $1`,
            row.id,
        );
        expect(raw[0].tokenEncrypted).toMatch(/^v2:/);
        expect(raw[0].tokenEncrypted).not.toContain('never-kept');
        const status = await getWorkIqStatus(ctxFor(T1));
        expect(status.staged?.expiresAt).toBe(row.expiresAt.toISOString());
        expect(JSON.stringify(status)).not.toContain(token);
    });

    it('replaces a staged token on reconnect', async () => {
        entraAnswers(OWN_OID);
        await callback(T1);
        await callback(T1);
        expect(await tokensOf(T1)).toHaveLength(1);
    });

    it('stores nothing for somebody else\'s account, and audits the code', async () => {
        entraAnswers(OTHER_OID);
        expect(await callback(T1)).toBe('not_your_account');
        expect(await tokensOf(T1)).toHaveLength(0);
        const last = (await auditActions(T1)).pop();
        expect(last).toEqual({
            action: 'AGENT365_WORK_IQ_CONNECT_FAILED',
            after: { outcome: 'not_your_account', code: 'ACCOUNT_IS_NOT_THE_MEMBERS' },
        });
    });

    it('stores nothing when the member is not in the directory sync', async () => {
        await prisma.connectedIdentityAccount.updateMany({ where: { tenantId: T1 }, data: { email: 'someone@else.test' } });
        try {
            entraAnswers(OWN_OID);
            expect(await callback(T1)).toBe('no_directory_match');
            expect(await tokensOf(T1)).toHaveLength(0);
        } finally {
            await prisma.connectedIdentityAccount.updateMany({ where: { tenantId: T1 }, data: { email: emailOf(T1) } });
        }
    });

    it('refuses an API key, an agent and a job, and a READER', async () => {
        for (const over of [{ apiKeyId: 'k1' }, { agentId: 'a1' }, { actorType: 'JOB' as const }]) {
            expect(await reasonOf(callback(T1, over))).toBe('WORK_IQ_NOT_A_PERSON');
            expect(await reasonOf(startWorkIqConsent(ctxFor(T1, 'EDITOR', over), { redirectUri: 'x', state: 's', codeChallenge: 'c' }))).toBe(
                'WORK_IQ_NOT_A_PERSON',
            );
        }
        expect(await reasonOf(startWorkIqConsent(ctxFor(T1, 'READER'), { redirectUri: 'x', state: 's', codeChallenge: 'c' }))).toBeDefined();
        expect((await getWorkIqStatus(ctxFor(T1, 'READER'))).mayConnect).toBe(false);
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });

    it('is not available without the sign-in app', async () => {
        await prisma.integrationConnection.update({
            where: { id: seeded[T2].connectionId },
            data: { configJson: { tenantId: ENTRA_TENANT, clientId: BLUEPRINT } },
        });
        try {
            expect((await getWorkIqStatus(ctxFor(T2))).availability).toBe('NOT_CONFIGURED');
            expect(await reasonOf(startWorkIqConsent(ctxFor(T2), { redirectUri: 'x', state: 's', codeChallenge: 'c' }))).toBe(
                'WORK_IQ_NOT_AVAILABLE',
            );
            expect(await callback(T2)).toBe('not_available');
        } finally {
            await prisma.integrationConnection.update({
                where: { id: seeded[T2].connectionId },
                data: { configJson: { tenantId: ENTRA_TENANT, clientId: BLUEPRINT, workIqClientId: CLIENT } },
            });
        }
    });
});

describe('a run holds the token, and only for its life', () => {
    it('is claimed by the member\'s next run, read by it, and erased when it settles', async () => {
        const token = entraAnswers(OWN_OID);
        await callback(T1);
        const run = await runFor(T1);
        const claim = await runInTenantContext(ctxFor(T1), (db) => claimWorkIqTokenForRun(db, ctxFor(T1), run.id));
        expect(claim.ok).toBe(true);
        expect((await getWorkIqStatus(ctxFor(T1))).staged).toBeNull();

        const held = await runInTenantContext(ctxFor(T1), (db) => readWorkIqTokenForRun(db, T1, run.id));
        expect(held).toMatchObject({ accessToken: token, entraObjectId: OWN_OID });

        // A second run finds nothing staged.
        const second = await runFor(T1);
        expect(await runInTenantContext(ctxFor(T1), (db) => claimWorkIqTokenForRun(db, ctxFor(T1), second.id))).toEqual({
            ok: false,
            reason: 'NOT_CONNECTED',
        });

        // A disconnect leaves the claimed token with its run.
        expect(await disconnectWorkIq(ctxFor(T1))).toEqual({ removed: false });
        expect(await tokensOf(T1)).toHaveLength(1);

        // Settling erases it, whatever writes the status.
        await prisma.workflowRun.update({ where: { id: run.id }, data: { status: 'COMPLETED' } });
        expect(await tokensOf(T1)).toHaveLength(0);
    });

    it('never claims an expired token, and the sweep removes it', async () => {
        entraAnswers(OWN_OID);
        await callback(T1);
        await prisma.agent365WorkIqToken.updateMany({ where: { tenantId: T1 }, data: { expiresAt: new Date(Date.now() - 1000) } });
        const run = await runFor(T1);
        expect(await runInTenantContext(ctxFor(T1), (db) => claimWorkIqTokenForRun(db, ctxFor(T1), run.id))).toEqual({
            ok: false,
            reason: 'NOT_CONNECTED',
        });

        await callback(T1);
        const claimed = await runFor(T1);
        await runInTenantContext(ctxFor(T1), (db) => claimWorkIqTokenForRun(db, ctxFor(T1), claimed.id));
        await prisma.agent365WorkIqToken.updateMany({ where: { tenantId: T1 }, data: { expiresAt: new Date(Date.now() - 1000) } });
        expect(await runInTenantContext(ctxFor(T1), (db) => readWorkIqTokenForRun(db, T1, claimed.id))).toBeNull();
        expect(await deleteExpiredWorkIqTokens()).toBeGreaterThanOrEqual(1);
        expect(await tokensOf(T1)).toHaveLength(0);
    });

    it('lets the database refuse a claimed row without a claim time', async () => {
        entraAnswers(OWN_OID);
        await callback(T1);
        const run = await runFor(T1);
        await expect(
            prisma.agent365WorkIqToken.updateMany({ where: { tenantId: T1 }, data: { runId: run.id } }),
        ).rejects.toThrow(/claim_shape/);
    });

    it('disconnect removes the staged token and audits it', async () => {
        entraAnswers(OWN_OID);
        await callback(T1);
        expect(await disconnectWorkIq(ctxFor(T1))).toEqual({ removed: true });
        expect(await tokensOf(T1)).toHaveLength(0);
        expect((await auditActions(T1)).pop()?.action).toBe('AGENT365_WORK_IQ_DISCONNECTED');
    });
});

describe('two tenants', () => {
    it('never sees nor claims another tenant\'s token', async () => {
        entraAnswers(OWN_OID);
        await callback(T1);
        expect((await getWorkIqStatus(ctxFor(T2))).staged).toBeNull();
        const otherRun = await runFor(T2);
        // T2's member claiming with T1's user id still reads only T2's rows (RLS + tenantId).
        const crossCtx = { tenantId: T2, userId: seeded[T1].userId };
        expect(await runInTenantContext(ctxFor(T2), (db) => claimWorkIqTokenForRun(db, crossCtx, otherRun.id))).toEqual({
            ok: false,
            reason: 'NOT_CONNECTED',
        });
        expect(await tokensOf(T1)).toHaveLength(1);
    });
});

describe('the run\'s Work IQ token, on-behalf-of the member (Step 5b1)', () => {
    const AGENT_APP = 'cccccccc-dddd-4eee-8fff-000000000000';

    /** A registered agent with an ACTIVE Entra identity made through T1's connection. */
    async function agentWithIdentity(t: string, state: 'ACTIVE' | 'PENDING' = 'ACTIVE') {
        const ownerCtx = ctxFor(t, 'OWNER');
        const aiSystem = await prisma.aiSystem.create({ data: { tenantId: t, name: `Host ${randomUUID()}`, ownerUserId: seeded[t].userId } });
        const agent = await createRegisteredAgent(ownerCtx, {
            aiSystemId: aiSystem.id,
            name: `Agent ${randomUUID().slice(0, 6)}`,
            autonomyLevel: 2,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'COMPENSABLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: seeded[t].userId,
        });
        await prisma.agentEntraIdentity.create({
            data: {
                tenantId: t,
                registeredAgentId: agent.id,
                connectionId: seeded[t].connectionId,
                state,
                entraTenantId: ENTRA_TENANT,
                blueprintAppId: BLUEPRINT,
                registeredByUserId: seeded[t].userId,
                ...(state === 'ACTIVE'
                    ? { entraObjectId: '99999999-1111-4222-8333-444444444444', entraAppId: AGENT_APP, registeredAt: new Date() }
                    : {}),
            },
        });
        return agent;
    }

    function oboToken(over: Record<string, unknown> = {}): string {
        const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
        return `${b({ alg: 'RS256' })}.${b({
            aud: 'api://workiq.svc.cloud.microsoft',
            scp: 'WorkIQ.Read',
            oid: OWN_OID,
            azp: AGENT_APP,
            tid: ENTRA_TENANT,
            ...over,
        })}.sig`;
    }

    /** Sign in, start a run of `agentId`, and let the run claim the token. */
    async function claimedRun(t: string, agentId: string): Promise<{ runId: string; memberToken: string }> {
        const memberToken = entraAnswers(OWN_OID);
        await callback(t);
        const run = await prisma.workflowRun.create({
            data: { tenantId: t, workflowKey: 'posture-review', status: 'RUNNING', agentId },
        });
        const claim = await runInTenantContext(ctxFor(t), (db) => claimWorkIqTokenForRun(db, ctxFor(t), run.id));
        expect(claim.ok).toBe(true);
        mockSafeFetch.mockReset();
        return { runId: run.id, memberToken };
    }

    const formOf = (call: [string, RequestInit | undefined]) =>
        Object.fromEntries(new URLSearchParams(String(call[1]?.body)));

    it('exchanges the member\'s own token through the agent identity, and returns a token for Work IQ', async () => {
        const agent = await agentWithIdentity(T1);
        const { runId, memberToken } = await claimedRun(T1, agent.id);
        const issued = oboToken();
        mockSafeFetch
            .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'T1-exchange' }), { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: issued }), { status: 200 }));

        const result = await workIqTokenForRun(ctxFor(T1), runId);

        expect(result).toMatchObject({ ok: true, token: issued, memberObjectId: OWN_OID });
        const [hop1, hop2] = mockSafeFetch.mock.calls;
        expect(formOf(hop1)).toMatchObject({ client_id: BLUEPRINT, fmi_path: AGENT_APP, client_secret: 'fixture' }); // pragma: allowlist secret — a fixture
        expect(formOf(hop2)).toMatchObject({
            client_id: AGENT_APP,
            client_assertion: 'T1-exchange',
            assertion: memberToken,
            requested_token_use: 'on_behalf_of',
            scope: 'api://workiq.svc.cloud.microsoft/.default',
        });
        // Nothing new is stored: the run still holds exactly the member's token.
        expect((await tokensOf(T1)).map((r) => r.runId)).toEqual([runId]);
    });

    it('refuses a token Entra issued for another member', async () => {
        const agent = await agentWithIdentity(T1);
        const { runId } = await claimedRun(T1, agent.id);
        mockSafeFetch
            .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'T1-exchange' }), { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: oboToken({ oid: OTHER_OID }) }), { status: 200 }));
        expect(await workIqTokenForRun(ctxFor(T1), runId)).toEqual({ ok: false, refusal: 'TOKEN_NOT_FOR_THIS_MEMBER' });
    });

    it('asks Entra nothing for a run that holds no token, or whose agent identity is not active', async () => {
        const active = await agentWithIdentity(T1);
        const bare = await prisma.workflowRun.create({
            data: { tenantId: T1, workflowKey: 'posture-review', status: 'RUNNING', agentId: active.id },
        });
        expect(await workIqTokenForRun(ctxFor(T1), bare.id)).toEqual({ ok: false, refusal: 'NO_MEMBER_TOKEN' });

        const pending = await agentWithIdentity(T1, 'PENDING');
        const { runId } = await claimedRun(T1, pending.id);
        expect(await workIqTokenForRun(ctxFor(T1), runId)).toEqual({ ok: false, refusal: 'AGENT_IDENTITY_NOT_ACTIVE' });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });

    it('has nothing to exchange once the run has settled', async () => {
        const agent = await agentWithIdentity(T1);
        const { runId } = await claimedRun(T1, agent.id);
        await prisma.workflowRun.update({ where: { id: runId }, data: { status: 'FAILED' } });
        expect(await workIqTokenForRun(ctxFor(T1), runId)).toEqual({ ok: false, refusal: 'NO_MEMBER_TOKEN' });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });

    it('never reads another tenant\'s run token', async () => {
        const agent = await agentWithIdentity(T1);
        const { runId } = await claimedRun(T1, agent.id);
        expect(await workIqTokenForRun(ctxFor(T2), runId)).toEqual({ ok: false, refusal: 'NO_MEMBER_TOKEN' });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });
});

describe('a run claims its member\'s sign-in and calls Work IQ as them (Steps 5b3, 5b4)', () => {
    const AGENT_APP = 'cccccccc-dddd-4eee-8fff-000000000000';
    // Microsoft's tool reference: `ask` is a read, `do_action` a write. Neither
    // carries annotations, which is the case the read list exists for.
    const ASK = { name: 'ask', description: 'Ask Microsoft 365 Copilot.', inputSchema: { type: 'object' } };
    const DO_ACTION = { name: 'do_action', description: 'Send mail, copy or move.', inputSchema: { type: 'object' } };

    async function agentWithWorkIq(t: string, grants: readonly string[] = ['ask', 'do_action']) {
        const aiSystem = await prisma.aiSystem.create({ data: { tenantId: t, name: `Host ${randomUUID()}`, ownerUserId: seeded[t].userId } });
        const agent = await createRegisteredAgent(ctxFor(t, 'OWNER'), {
            aiSystemId: aiSystem.id,
            name: `Agent ${randomUUID().slice(0, 6)}`,
            autonomyLevel: 2,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'COMPENSABLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: seeded[t].userId,
        });
        await prisma.agentEntraIdentity.create({
            data: {
                tenantId: t,
                registeredAgentId: agent.id,
                connectionId: seeded[t].connectionId,
                state: 'ACTIVE',
                entraTenantId: ENTRA_TENANT,
                blueprintAppId: BLUEPRINT,
                registeredByUserId: seeded[t].userId,
                entraObjectId: '99999999-1111-4222-8333-444444444444',
                entraAppId: AGENT_APP,
                registeredAt: new Date(),
            },
        });
        const workIq = await prisma.integrationConnection.create({
            data: {
                tenantId: t,
                provider: 'mcp-server',
                name: `Work IQ ${randomUUID().slice(0, 6)}`,
                isEnabled: true,
                externalWriteMode: 'AUTOMATIC',
                configJson: { url: WORK_IQ_MCP_URL },
            },
        });
        for (const tool of [ASK, DO_ACTION]) {
            const h = hashToolManifest(tool);
            await prisma.mcpToolManifestPin.create({
                data: {
                    tenantId: t,
                    toolName: externalToolName(workIq.id, tool.name),
                    descriptionHash: h.descriptionHash,
                    schemaHash: h.schemaHash,
                    manifestHash: h.manifestHash,
                    annotationsHash: h.annotationsHash ?? null,
                    approvalSource: 'APPROVED',
                    approvedByUserId: seeded[t].userId,
                },
            });
        }
        for (const name of grants) {
            await prisma.registeredAgentTool.create({
                data: { tenantId: t, agentId: agent.id, toolName: externalToolName(workIq.id, name), grantedByUserId: seeded[t].userId },
            });
        }
        return { agent, workIqId: workIq.id, granted: new Set(grants.map((n) => externalToolName(workIq.id, n))) };
    }

    const signIn = async (t: string) => {
        entraAnswers(OWN_OID);
        await callback(t);
        mockSafeFetch.mockReset();
    };
    const newRun = (t: string, agentId: string) =>
        prisma.workflowRun.create({ data: { tenantId: t, workflowKey: 'posture-review', status: 'RUNNING', agentId } });
    const admit = (t: string, agentId: string, runId: string) => {
        const c = ctxFor(t, 'EDITOR', { agentId });
        return runInTenantContext(c, (db) => claimWorkIqAtAdmission(db, c, runId));
    };

    function oboToken(): string {
        const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
        return `${b({ alg: 'RS256' })}.${b({
            aud: 'api://workiq.svc.cloud.microsoft',
            scp: 'WorkIQ.Read',
            oid: OWN_OID,
            azp: AGENT_APP,
            tid: ENTRA_TENANT,
        })}.sig`;
    }

    /** Entra's two hops answer, then Work IQ lists ASK and DO_ACTION to the bearer it is shown. */
    function microsoftAnswers(issued: string): void {
        mockSafeFetch.mockImplementation(async (url, init) => {
            if (url.startsWith('https://login.microsoftonline.com/')) {
                const form = new URLSearchParams(String(init?.body));
                const token = form.get('requested_token_use') === 'on_behalf_of' ? issued : 'T1-exchange';
                return new Response(JSON.stringify({ access_token: token, expires_in: 3600 }), { status: 200 });
            }
            const body = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown };
            return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [ASK, DO_ACTION] } }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });
    }

    it('claims the staged sign-in at admission for an agent that holds a Work IQ grant', async () => {
        const { agent } = await agentWithWorkIq(T1);
        await signIn(T1);
        const run = await newRun(T1, agent.id);
        expect(await admit(T1, agent.id, run.id)).toBe('CLAIMED');
        expect((await tokensOf(T1)).map((r) => r.runId)).toEqual([run.id]);
    });

    it('leaves the sign-in staged for a run whose agent holds no Work IQ grant', async () => {
        const { agent } = await agentWithWorkIq(T1, []);
        await signIn(T1);
        const run = await newRun(T1, agent.id);
        expect(await admit(T1, agent.id, run.id)).toBe('NO_WORK_IQ_GRANT');
        expect((await tokensOf(T1)).map((r) => r.runId)).toEqual([null]);
    });

    it('reports a member who has not signed in, and the run goes on', async () => {
        const { agent } = await agentWithWorkIq(T1);
        const run = await newRun(T1, agent.id);
        expect(await admit(T1, agent.id, run.id)).toBe('NOT_CONNECTED');
    });

    it('offers the granted Work IQ read and write as the member, the read classified as one (Steps 5b3, 5b4)', async () => {
        const { agent, granted } = await agentWithWorkIq(T1);
        await signIn(T1);
        const run = await newRun(T1, agent.id);
        await admit(T1, agent.id, run.id);
        const issued = oboToken();
        microsoftAnswers(issued);

        const offered = await resolveGrantedExternalTools(ctxFor(T1, 'EDITOR', { agentId: agent.id }), granted, { runId: run.id });

        expect(offered.map((o) => o.def.name).sort()).toEqual(['ask', 'do_action']);
        const ask = offered.find((o) => o.def.name === 'ask')!;
        const doAction = offered.find((o) => o.def.name === 'do_action')!;
        expect(ask).toMatchObject({ classifiedRead: true, workIq: true, transport: { url: WORK_IQ_MCP_URL, authorization: `Bearer ${issued}` } });
        // The write is offered on the ladder: no read classification, the same token.
        expect(doAction.classifiedRead).toBeUndefined();
        expect(doAction).toMatchObject({ workIq: true, transport: { url: WORK_IQ_MCP_URL, authorization: `Bearer ${issued}` } });
        // Work IQ was shown the exchanged token, never the member's own.
        const toWorkIq = mockSafeFetch.mock.calls.filter(([u]) => u.startsWith(WORK_IQ_MCP_URL));
        expect(toWorkIq.length).toBeGreaterThan(0);
        for (const [, init] of toWorkIq) {
            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${issued}`);
        }
    });

    it('offers no Work IQ tool to a build that is not a run, or to a run holding no sign-in', async () => {
        const { agent, granted } = await agentWithWorkIq(T1);
        const c = ctxFor(T1, 'EDITOR', { agentId: agent.id });
        expect(await resolveGrantedExternalTools(c, granted)).toEqual([]);
        const run = await newRun(T1, agent.id);
        expect(await resolveGrantedExternalTools(c, granted, { runId: run.id })).toEqual([]);
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });
});
