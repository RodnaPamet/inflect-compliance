/**
 * Microsoft Agent 365, Step 5b2: reading a Work IQ server's tools with the
 * reviewer's own Microsoft sign-in, on real rows, with Entra's token endpoint
 * and Work IQ's `tools/list` faked behind `safeFetch`.
 *
 * Owner decisions of 2026-12-13, each held here:
 *   - ONE SIGN-IN, THE LIST KEPT 15 MINUTES: the callback reads `tools/list`
 *     once and keeps only the definitions, encrypted; no token is stored, and
 *     the catalogue (and so a pin) reads that list until it expires.
 *   - THE SIGN-IN APP ASKS FOR WORK IQ DIRECTLY: the code exchange asks for
 *     Work IQ's scope and accepts only a Work IQ audience.
 * And the rules carried from 5a: the account must be the reviewer's own; a
 * person only. A Work IQ server is never called with a stored credential,
 * and is not offered to a run in this step. One tenant never reads another's
 * list.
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
import {
    WORK_IQ_TOOL_LIST_TTL_MS,
    completeWorkIqToolReview,
    deleteExpiredWorkIqToolLists,
    readWorkIqToolList,
    startWorkIqToolReview,
} from '@/app-layer/usecases/agent-365-work-iq-tool-review';
import {
    approveExternalToolManifest,
    listExternalMcpTools,
    resolveGrantedExternalTools,
} from '@/app-layer/usecases/external-mcp-tools';
import { authorizationFor } from '@/app-layer/integrations/mcp/token';
import { WORK_IQ_APP_ID, WORK_IQ_MCP_URL } from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-server';
import { externalToolName } from '@/lib/mcp/external-tool-name';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T1 = `wiqt-one-${SUITE}`;
const T2 = `wiqt-two-${SUITE}`;
const TENANTS = [T1, T2];

const ENTRA_TENANT = '11111111-2222-4333-8444-555555555555';
const BLUEPRINT = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const CLIENT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OWN_OID = '0f0f0f0f-1111-4222-8333-444444444444';
const OTHER_OID = '0e0e0e0e-1111-4222-8333-444444444444';

const TOOLS = [
    {
        name: 'ask',
        description: 'Ask Microsoft 365 Copilot a question about your work.',
        inputSchema: { type: 'object', properties: { question: { type: 'string' } } },
        annotations: { readOnlyHint: true },
    },
    {
        name: 'create_entity',
        description: 'Create an item in Microsoft 365.',
        inputSchema: { type: 'object', properties: { kind: { type: 'string' } } },
        annotations: { readOnlyHint: false },
    },
];

interface Seeded {
    userId: string;
    workIqId: string;
}
const seeded: Record<string, Seeded> = {};
const emailOf = (t: string) => `reviewer@${t}.test`;
const ctxFor = (t: string, role = 'OWNER', over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(role, { tenantId: t, tenantSlug: t, userId: seeded[t].userId, ...over });

function workIqToken(over: Record<string, unknown> = {}): string {
    const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b({ alg: 'RS256' })}.${b({
        aud: WORK_IQ_APP_ID,
        tid: ENTRA_TENANT,
        oid: OWN_OID,
        scp: 'WorkIQ.Read',
        exp: Math.floor(Date.now() / 1000) + 3600,
        ...over,
    })}.sig`;
}

/** Entra issues `token`; Work IQ answers `tools/list` with TOOLS (echoing the request id). */
function microsoftAnswers(token: string, tools: unknown[] = TOOLS): void {
    mockSafeFetch.mockImplementation(async (url, init) => {
        if (url.startsWith('https://login.microsoftonline.com/')) {
            return new Response(JSON.stringify({ access_token: token, expires_in: 3600 }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown };
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    });
}

const review = (t: string, over: Partial<RequestContext> = {}, now?: () => number) =>
    completeWorkIqToolReview(ctxFor(t, 'OWNER', over), {
        connectionId: seeded[t].workIqId,
        code: 'code',
        codeVerifier: 'v'.repeat(43),
        redirectUri: 'https://app.example/api/integrations/agent-365/work-iq/callback',
        now,
    });

async function seedTenant(t: string): Promise<void> {
    await createTenantWithDek({ id: t, name: t, slug: t });
    const user = await prisma.user.create({ data: { email: emailOf(t), emailHash: hashForLookup(emailOf(t)) } });
    await prisma.tenantMembership.create({ data: { tenantId: t, userId: user.id, role: Role.OWNER, status: MembershipStatus.ACTIVE } });
    await prisma.integrationConnection.create({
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
    const workIq = await prisma.integrationConnection.create({
        data: {
            tenantId: t,
            provider: 'mcp-server',
            name: 'Work IQ',
            isEnabled: true,
            configJson: { url: WORK_IQ_MCP_URL },
            externalWriteMode: 'DRY_RUN',
        },
    });
    seeded[t] = { userId: user.id, workIqId: workIq.id };
}

async function clearOwnRows(): Promise<void> {
    const t = { tenantId: { in: TENANTS } };
    await prisma.agent365WorkIqToolCatalogue.deleteMany({ where: t });
    await prisma.mcpToolManifestPin.deleteMany({ where: t });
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
    await prisma.agent365WorkIqToolCatalogue.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.mcpToolManifestPin.deleteMany({ where: { tenantId: { in: TENANTS } } });
});
afterAll(async () => {
    await clearOwnRows();
});

const formOf = (call: [string, RequestInit | undefined]) =>
    Object.fromEntries(new URLSearchParams(String(call[1]?.body)));

describe('reading Work IQ\'s tools with the reviewer\'s own sign-in', () => {
    it('asks the sign-in app for Work IQ\'s scope', async () => {
        const { authorizeUrl } = await startWorkIqToolReview(ctxFor(T1), {
            connectionId: seeded[T1].workIqId,
            redirectUri: 'https://app.example/cb',
            state: 's',
            codeChallenge: 'c',
        });
        const url = new URL(authorizeUrl);
        expect(url.searchParams.get('client_id')).toBe(CLIENT);
        expect(url.searchParams.get('scope')).toBe('api://workiq.svc.cloud.microsoft/.default');
        expect(url.searchParams.get('scope')).not.toContain('offline_access');
    });

    it('reads tools/list once with the token, keeps only the definitions, encrypted, for 15 minutes', async () => {
        const token = workIqToken();
        microsoftAnswers(token);
        const t0 = Date.now();

        await expect(review(T1, {}, () => t0)).resolves.toBe('tools_read');

        const [exchange, list] = mockSafeFetch.mock.calls;
        expect(formOf(exchange)).toMatchObject({ client_id: CLIENT, scope: 'api://workiq.svc.cloud.microsoft/.default' });
        expect(list[0]).toBe(WORK_IQ_MCP_URL);
        expect(new Headers(list[1]?.headers).get('authorization')).toBe(`Bearer ${token}`);

        const raw = await prisma.agent365WorkIqToolCatalogue.findFirstOrThrow({ where: { tenantId: T1 } });
        expect(raw.connectionId).toBe(seeded[T1].workIqId);
        expect(raw.readByUserId).toBe(seeded[T1].userId);
        expect(raw.expiresAt.getTime() - raw.readAt.getTime()).toBe(WORK_IQ_TOOL_LIST_TTL_MS);
        expect(raw.toolsJson).not.toContain('create_entity'); // encrypted at rest
        expect(JSON.stringify(raw)).not.toContain(token);

        const kept = await readWorkIqToolList(ctxFor(T1), seeded[T1].workIqId, new Date(t0 + 1000));
        expect(kept?.tools.map((x) => x.name)).toEqual(['ask', 'create_entity']);
        expect(kept?.advertised).toBe(2);
    });

    it('lists and pins from the kept list, without calling Work IQ again', async () => {
        microsoftAnswers(workIqToken());
        await review(T1);
        mockSafeFetch.mockReset();

        const catalogue = await listExternalMcpTools(ctxFor(T1), seeded[T1].workIqId);
        expect(catalogue.tools.map((x) => x.advertisedName)).toEqual(['ask', 'create_entity']);
        expect(catalogue.workIqToolList?.expiresAt).toEqual(expect.any(String));
        const ask = catalogue.tools.find((x) => x.advertisedName === 'ask')!;

        await approveExternalToolManifest(ctxFor(T1), {
            connectionId: seeded[T1].workIqId,
            toolName: 'ask',
            expectedManifestHash: ask.liveManifestHash,
        });
        const pin = await prisma.mcpToolManifestPin.findFirstOrThrow({
            where: { tenantId: T1, toolName: externalToolName(seeded[T1].workIqId, 'ask') },
        });
        expect(pin.manifestHash).toBe(ask.liveManifestHash);
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });

    it('answers a named 409 when no list was read, or the last one expired', async () => {
        await expect(listExternalMcpTools(ctxFor(T1), seeded[T1].workIqId)).rejects.toMatchObject({
            status: 409,
            details: { reason: 'WORK_IQ_TOOLS_NOT_READ' },
        });
        microsoftAnswers(workIqToken());
        const long = Date.now() - WORK_IQ_TOOL_LIST_TTL_MS - 60_000;
        await review(T1, {}, () => long);
        await expect(listExternalMcpTools(ctxFor(T1), seeded[T1].workIqId)).rejects.toMatchObject({ status: 409 });
        expect(await deleteExpiredWorkIqToolLists()).toBeGreaterThanOrEqual(1);
        expect(await prisma.agent365WorkIqToolCatalogue.count({ where: { tenantId: T1 } })).toBe(0);
    });

    it('keeps nothing for somebody else\'s account, a token for another resource, or an unreachable server', async () => {
        microsoftAnswers(workIqToken({ oid: OTHER_OID }));
        await expect(review(T1)).resolves.toBe('not_your_account');

        microsoftAnswers(workIqToken({ aud: 'https://graph.microsoft.com' }));
        await expect(review(T1)).resolves.toBe('exchange_failed');

        mockSafeFetch.mockImplementation(async (url) =>
            url.startsWith('https://login.microsoftonline.com/')
                ? new Response(JSON.stringify({ access_token: workIqToken(), expires_in: 3600 }), {
                      status: 200,
                      headers: { 'content-type': 'application/json' },
                  })
                : new Response('', { status: 503 }),
        );
        await expect(review(T1)).resolves.toBe('server_unreachable');

        expect(await prisma.agent365WorkIqToolCatalogue.count({ where: { tenantId: T1 } })).toBe(0);
        const failures = await prisma.auditLog.findMany({
            where: { tenantId: T1, action: 'AGENT365_WORK_IQ_TOOLS_READ_FAILED' },
            select: { detailsJson: true },
        });
        expect(failures.map((f) => (f.detailsJson as { after?: { outcome?: string } }).after?.outcome).sort()).toEqual(
            ['exchange_failed', 'not_your_account', 'server_unreachable'],
        );
    });

    it('refuses an API key, an agent and a job, and a role without the register key', async () => {
        for (const over of [{ apiKeyId: 'k' }, { agentId: 'a' }, { actorType: 'JOB' as const }]) {
            await expect(review(T1, over)).rejects.toMatchObject({ status: 403 });
        }
        await expect(
            completeWorkIqToolReview(ctxFor(T1, 'EDITOR'), {
                connectionId: seeded[T1].workIqId,
                code: 'c',
                codeVerifier: 'v'.repeat(43),
                redirectUri: 'https://app.example/cb',
            }),
        ).rejects.toMatchObject({ status: 403 });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });
});

describe('a Work IQ server takes no stored credential, and no run yet', () => {
    it('authorizationFor refuses a Work IQ address, whatever the secrets hold', async () => {
        await expect(
            authorizationFor(seeded[T1].workIqId, { url: WORK_IQ_MCP_URL }, { authorization: 'Bearer pasted' }),
        ).rejects.toThrow(/person's Microsoft sign-in/);
    });

    it('contributes no tool to a run even when granted and pinned', async () => {
        microsoftAnswers(workIqToken());
        await review(T1);
        const ask = (await listExternalMcpTools(ctxFor(T1), seeded[T1].workIqId)).tools.find((x) => x.advertisedName === 'ask')!;
        await approveExternalToolManifest(ctxFor(T1), {
            connectionId: seeded[T1].workIqId,
            toolName: 'ask',
            expectedManifestHash: ask.liveManifestHash,
        });
        mockSafeFetch.mockReset();

        const offered = await resolveGrantedExternalTools(ctxFor(T1), new Set([externalToolName(seeded[T1].workIqId, 'ask')]));
        expect(offered).toEqual([]);
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });
});

describe('two tenants', () => {
    it('never reads another tenant\'s list', async () => {
        microsoftAnswers(workIqToken());
        await review(T1);
        expect(await readWorkIqToolList(ctxFor(T2), seeded[T1].workIqId)).toBeNull();
        await expect(listExternalMcpTools(ctxFor(T2), seeded[T1].workIqId)).rejects.toMatchObject({ status: 404 });
    });
});
