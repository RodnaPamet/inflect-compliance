/**
 * Microsoft Agent 365, Step 2 (#6337) — Entra agent identities for registered
 * agents, on real rows, over a faux Entra and Graph (a mocked `safeFetch`).
 *
 * Owner decisions of 2026-12-12, each held here:
 *   1. EXPLICIT: an identity exists only after a person registers the agent,
 *      with the register key; a READER, an API key and an agent are refused.
 *   2. THE OWNER IS THE SPONSOR, OR NOTHING IS CREATED: matched by exact email
 *      in the Entra directory sync of the SAME tenant as the blueprint; no
 *      match, two matches and a match in another directory each refuse, and
 *      no Graph create is sent.
 *   3. DISABLED IN ENTRA REFUSES RUNS: the gate reads Graph for an agent with
 *      an ACTIVE identity and refuses disabled, deleted and unreadable; an
 *      agent with none is not read.
 *   4. NO LADDER: register and remove are direct Graph writes, audited.
 *   5. RETIREMENT DISABLES IT: `retireRegisteredAgent` sets the identity's
 *      `accountEnabled` to false once the retirement commits; a disable Graph
 *      does not confirm leaves the row ACTIVE for the page's retry, and never
 *      undoes the retirement.
 * And: a failed create leaves no row; a removed identity can be registered
 * again; one tenant can neither see nor register another's agent.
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
import { createRegisteredAgent, retireRegisteredAgent } from '@/app-layer/usecases/agent-registry';
import {
    agentEntraIdentityRunRefusal,
    getAgentEntraIdentity,
    registerAgentWithAgent365,
    removeAgentEntraIdentity,
    retryRetirementDisable,
} from '@/app-layer/usecases/agent-entra-identity';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T1 = `a365-one-${SUITE}`;
const T2 = `a365-two-${SUITE}`;
const TENANTS = [T1, T2];

const ENTRA_TENANT = '11111111-2222-4333-8444-555555555555';
const OTHER_ENTRA_TENANT = '99999999-2222-4333-8444-555555555555';
const BLUEPRINT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OWNER_OID = '0f0f0f0f-1111-4222-8333-444444444444';

interface Seeded { ownerUserId: string; agentId: string; a365ConnectionId: string; directoryConnectionId: string }
const seeded: Record<string, Seeded> = {};
const emailOf = (t: string) => `owner@${t}.test`;
const ctxFor = (t: string, role = 'OWNER', over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(role, { tenantId: t, tenantSlug: t, userId: seeded[t].ownerUserId, ...over });

// ── The faux Entra + Graph ──────────────────────────────────────────────────
interface FauxIdentity { objectId: string; appId: string; accountEnabled: boolean }
const identities = new Map<string, FauxIdentity>();
let createStatus = 201;
let readStatus: number | null = null;
let patchStatus: number | null = null;
const patchBodies: unknown[] = [];
const createBodies: unknown[] = [];

function json(status: number, body: unknown): Response {
    return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
function tokenFor(claims: Record<string, unknown>): string {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${enc({ alg: 'RS256' })}.${enc(claims)}.sig`;
}
mockSafeFetch.mockImplementation(async (url, init) => {
    const method = init?.method ?? 'GET';
    if (url.startsWith('https://login.microsoftonline.com/')) {
        return json(200, { access_token: tokenFor({ tid: ENTRA_TENANT, appid: BLUEPRINT, roles: ['AgentIdentity.CreateAsManager'] }) });
    }
    if (method === 'POST' && url === 'https://graph.microsoft.com/beta/servicePrincipals/microsoft.graph.agentIdentity') {
        createBodies.push(JSON.parse(String(init?.body)));
        if (createStatus !== 201) return json(createStatus, { error: { code: 'x', message: 'graph text never shown' } });
        const id: FauxIdentity = { objectId: randomUUID(), appId: randomUUID(), accountEnabled: true };
        identities.set(id.objectId, id);
        return json(201, { id: id.objectId, appId: id.appId });
    }
    const m = /servicePrincipals\/([0-9a-f-]{36})/.exec(url);
    if (m && method === 'GET') {
        if (readStatus) return json(readStatus, {});
        const id = identities.get(m[1]);
        return id ? json(200, { id: id.objectId, appId: id.appId, accountEnabled: id.accountEnabled }) : json(404, {});
    }
    if (m && method === 'PATCH' && url.startsWith('https://graph.microsoft.com/beta/servicePrincipals/')) {
        patchBodies.push(JSON.parse(String(init?.body)));
        if (patchStatus) return json(patchStatus, {});
        const id = identities.get(m[1]);
        if (!id) return json(404, {});
        id.accountEnabled = (JSON.parse(String(init?.body)) as { accountEnabled: boolean }).accountEnabled;
        return new Response(null, { status: 204 });
    }
    if (m && method === 'DELETE') {
        const existed = identities.delete(m[1]);
        return new Response(null, { status: existed ? 204 : 404 });
    }
    throw new Error(`unexpected request ${method} ${url}`);
});

// ── Seed ────────────────────────────────────────────────────────────────────
async function seedTenant(t: string): Promise<void> {
    await createTenantWithDek({ id: t, name: t, slug: t });
    const user = await prisma.user.create({ data: { email: emailOf(t), emailHash: hashForLookup(emailOf(t)) } });
    await prisma.tenantMembership.create({ data: { tenantId: t, userId: user.id, role: Role.OWNER, status: MembershipStatus.ACTIVE } });
    seeded[t] = { ownerUserId: user.id } as Seeded;
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId: t, name: `Host ${t}`, ownerUserId: user.id } });
    const agent = await createRegisteredAgent(ctxFor(t), {
        aiSystemId: aiSystem.id,
        name: `Agent ${t}`,
        autonomyLevel: 2,
        dataAccessScope: 'READ_TENANT_DATA',
        reversibility: 'COMPENSABLE',
        provenance: 'FIRST_PARTY',
        ownerUserId: user.id,
    });
    const a365 = await prisma.integrationConnection.create({
        data: {
            tenantId: t,
            provider: 'microsoft-agent-365',
            name: 'Agent 365',
            isEnabled: true,
            configJson: { tenantId: ENTRA_TENANT, clientId: BLUEPRINT },
            secretEncrypted: await sealTenantSecret(t, JSON.stringify({ clientSecret: 'fixture' })), // pragma: allowlist secret — a fixture
        },
    });
    const directory = await prisma.integrationConnection.create({
        data: { tenantId: t, provider: 'entra-id', name: 'Entra', isEnabled: true, configJson: { tenantId: ENTRA_TENANT, clientId: BLUEPRINT } },
    });
    await prisma.connectedIdentityAccount.create({
        data: { tenantId: t, provider: 'entra-id', connectionId: directory.id, externalUserId: OWNER_OID, email: emailOf(t).toUpperCase(), syncedAt: new Date() },
    });
    Object.assign(seeded[t], { agentId: agent.id, a365ConnectionId: a365.id, directoryConnectionId: directory.id });
}

async function clearOwnRows(): Promise<void> {
    const t = { tenantId: { in: TENANTS } };
    await prisma.agentEntraIdentity.deleteMany({ where: t });
    await prisma.connectedIdentityAccount.deleteMany({ where: t });
    await prisma.integrationConnection.deleteMany({ where: t });
    await prisma.registeredAgent.deleteMany({ where: t });
    await prisma.aiSystem.deleteMany({ where: t });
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
afterAll(async () => {
    await clearOwnRows();
    await prisma.$disconnect();
});
beforeEach(() => {
    createStatus = 201;
    readStatus = null;
    patchStatus = null;
    createBodies.length = 0;
    patchBodies.length = 0;
});

const reasonOf = async (p: Promise<unknown>): Promise<string | undefined> => {
    try {
        await p;
        return undefined;
    } catch (err) {
        return ((err as { details?: { reason?: string } }).details?.reason) ?? (err as Error).name;
    }
};

// ═════════════════════════════════════════════════════════════════════

describe('registering an agent with Agent 365', () => {
    it('is not gated before anybody registers it', async () => {
        expect(await agentEntraIdentityRunRefusal(T1, seeded[T1].agentId)).toBeNull();
        expect(mockSafeFetch).not.toHaveBeenCalledWith(expect.stringContaining('graph.microsoft.com'), expect.anything());
        const page = await getAgentEntraIdentity(ctxFor(T1), seeded[T1].agentId);
        expect(page).toMatchObject({
            identity: { state: 'NONE' },
            connection: 'CONNECTED',
            agentRetired: false,
            offers: { register: true, remove: false, retryDisable: false },
        });
        // A READER sees the state and is offered nothing.
        expect((await getAgentEntraIdentity(ctxFor(T1, 'READER'), seeded[T1].agentId)).offers)
            .toEqual({ register: false, remove: false, retryDisable: false });
    });

    it('creates the identity with the owner as sponsor, records it ACTIVE and audits it', async () => {
        const view = await registerAgentWithAgent365(ctxFor(T1), seeded[T1].agentId);
        expect(view).toMatchObject({ state: 'ACTIVE', entraTenantId: ENTRA_TENANT, blueprintAppId: BLUEPRINT, sponsorObjectId: OWNER_OID });
        expect(createBodies).toEqual([
            {
                displayName: `Inflect: Agent ${T1} (${seeded[T1].agentId})`,
                agentIdentityBlueprintId: BLUEPRINT,
                'sponsors@odata.bind': [`https://graph.microsoft.com/v1.0/users/${OWNER_OID}`],
            },
        ]);
        const audit = await prisma.auditLog.findFirst({ where: { tenantId: T1, action: 'AGENT_ENTRA_IDENTITY_CREATED' } });
        expect(audit?.entityId).toBe(seeded[T1].agentId);
    });

    it('refuses a second registration of the same agent', async () => {
        expect(await reasonOf(registerAgentWithAgent365(ctxFor(T1), seeded[T1].agentId))).toBe('ALREADY_REGISTERED');
        expect(createBodies).toHaveLength(0);
    });
});

describe('the run gate reads Entra for a registered agent', () => {
    const identityOf = async () => {
        const row = await prisma.agentEntraIdentity.findFirstOrThrow({ where: { tenantId: T1, registeredAgentId: seeded[T1].agentId } });
        return identities.get(row.entraObjectId!)!;
    };

    it('lets an enabled identity run', async () => {
        expect(await agentEntraIdentityRunRefusal(T1, seeded[T1].agentId)).toBeNull();
    });

    it('refuses a disabled identity, and lets it run again once re-enabled', async () => {
        (await identityOf()).accountEnabled = false;
        expect(await agentEntraIdentityRunRefusal(T1, seeded[T1].agentId)).toBe('IDENTITY_DISABLED');
        (await identityOf()).accountEnabled = true;
        expect(await agentEntraIdentityRunRefusal(T1, seeded[T1].agentId)).toBeNull();
    });

    it('refuses an identity Graph cannot read: unknown is not enabled', async () => {
        readStatus = 503;
        expect(await agentEntraIdentityRunRefusal(T1, seeded[T1].agentId)).toBe('IDENTITY_UNREADABLE');
    });

    it('refuses when the connection the identity was made through is disabled', async () => {
        await prisma.integrationConnection.update({ where: { id: seeded[T1].a365ConnectionId }, data: { isEnabled: false } });
        try {
            expect(await agentEntraIdentityRunRefusal(T1, seeded[T1].agentId)).toBe('CONNECTION_UNAVAILABLE');
        } finally {
            await prisma.integrationConnection.update({ where: { id: seeded[T1].a365ConnectionId }, data: { isEnabled: true } });
        }
    });

    it('refuses an identity deleted in Entra', async () => {
        const id = await identityOf();
        identities.delete(id.objectId);
        expect(await agentEntraIdentityRunRefusal(T1, seeded[T1].agentId)).toBe('IDENTITY_DELETED');
        identities.set(id.objectId, id);
    });
});

describe('removing and registering again', () => {
    it('deletes the identity in Entra, marks the row DELETED, ungates the agent, and allows a new registration', async () => {
        const before = await prisma.agentEntraIdentity.findFirstOrThrow({ where: { tenantId: T1, registeredAgentId: seeded[T1].agentId } });
        const removed = await removeAgentEntraIdentity(ctxFor(T1), seeded[T1].agentId);
        expect(removed.state).toBe('DELETED');
        expect(identities.has(before.entraObjectId!)).toBe(false);
        expect(await agentEntraIdentityRunRefusal(T1, seeded[T1].agentId)).toBeNull();
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'AGENT_ENTRA_IDENTITY_DELETED' } })).toBe(1);

        const again = await registerAgentWithAgent365(ctxFor(T1), seeded[T1].agentId);
        expect(again.state).toBe('ACTIVE');
        expect(again.entraObjectId).not.toBe(before.entraObjectId);
    });
});

describe('the sponsor is the owner, or nothing is created', () => {
    it('refuses when the owner is not in the synced directory', async () => {
        await prisma.connectedIdentityAccount.updateMany({ where: { tenantId: T2 }, data: { email: 'someone-else@x.test' } });
        try {
            expect(await reasonOf(registerAgentWithAgent365(ctxFor(T2), seeded[T2].agentId))).toBe('OWNER_NOT_IN_DIRECTORY');
        } finally {
            await prisma.connectedIdentityAccount.updateMany({ where: { tenantId: T2 }, data: { email: emailOf(T2) } });
        }
        expect(createBodies).toHaveLength(0);
    });

    it('refuses a directory sync of another Entra tenant', async () => {
        await prisma.integrationConnection.update({ where: { id: seeded[T2].directoryConnectionId }, data: { configJson: { tenantId: OTHER_ENTRA_TENANT } } });
        try {
            expect(await reasonOf(registerAgentWithAgent365(ctxFor(T2), seeded[T2].agentId))).toBe('NO_ENTRA_DIRECTORY_SYNC');
        } finally {
            await prisma.integrationConnection.update({ where: { id: seeded[T2].directoryConnectionId }, data: { configJson: { tenantId: ENTRA_TENANT } } });
        }
        expect(createBodies).toHaveLength(0);
    });

    it('refuses two directory accounts carrying the owner\'s address', async () => {
        const twin = await prisma.connectedIdentityAccount.create({
            data: { tenantId: T2, provider: 'entra-id', connectionId: seeded[T2].directoryConnectionId, externalUserId: randomUUID(), email: emailOf(T2), syncedAt: new Date() },
        });
        try {
            expect(await reasonOf(registerAgentWithAgent365(ctxFor(T2), seeded[T2].agentId))).toBe('OWNER_AMBIGUOUS_IN_DIRECTORY');
        } finally {
            await prisma.connectedIdentityAccount.delete({ where: { id: twin.id } });
        }
        expect(createBodies).toHaveLength(0);
    });
});

describe('a failed create leaves nothing behind', () => {
    it('releases the claim when Graph refuses', async () => {
        createStatus = 403;
        expect(await reasonOf(registerAgentWithAgent365(ctxFor(T2), seeded[T2].agentId))).toBe('GRAPH_FORBIDDEN');
        expect(await prisma.agentEntraIdentity.count({ where: { tenantId: T2 } })).toBe(0);
    });
});

describe('who may register', () => {
    it('refuses a READER, an API key and an agent', async () => {
        expect(await reasonOf(registerAgentWithAgent365(ctxFor(T2, 'READER'), seeded[T2].agentId))).toBe('ForbiddenError');
        expect(await reasonOf(registerAgentWithAgent365(ctxFor(T2, 'OWNER', { apiKeyId: 'key_1' }), seeded[T2].agentId))).toBe('AGENT_365_PERSON_ONLY');
        expect(await reasonOf(registerAgentWithAgent365(ctxFor(T2, 'OWNER', { agentId: seeded[T2].agentId }), seeded[T2].agentId))).toBe('AGENT_365_PERSON_ONLY');
        expect(createBodies).toHaveLength(0);
    });
});

describe('two tenants', () => {
    it('one tenant can neither read nor register another\'s agent, and the gate does not cross', async () => {
        expect(await reasonOf(getAgentEntraIdentity(ctxFor(T2), seeded[T1].agentId))).toBe('NotFoundError');
        expect(await reasonOf(registerAgentWithAgent365(ctxFor(T2), seeded[T1].agentId))).toBe('NotFoundError');
        expect(await agentEntraIdentityRunRefusal(T2, seeded[T1].agentId)).toBeNull();
        expect(createBodies).toHaveLength(0);
    });
});

describe('retiring a registered agent disables its identity (decision 5)', () => {
    const newAgent = async (name: string) => {
        const host = await prisma.aiSystem.create({ data: { tenantId: T1, name: `Host ${name}`, ownerUserId: seeded[T1].ownerUserId } });
        return createRegisteredAgent(ctxFor(T1), {
            aiSystemId: host.id,
            name,
            autonomyLevel: 2,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'COMPENSABLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: seeded[T1].ownerUserId,
        });
    };
    const rowOf = (agentId: string) =>
        prisma.agentEntraIdentity.findFirstOrThrow({ where: { tenantId: T1, registeredAgentId: agentId } });

    it('sets accountEnabled to false in Entra once the retirement commits, and audits it', async () => {
        const agent = await newAgent(`Retiree ${SUITE}`);
        await registerAgentWithAgent365(ctxFor(T1), agent.id);
        const result = await retireRegisteredAgent(ctxFor(T1), agent.id);
        expect(result.entraIdentity).toBe('DISABLED');
        expect(patchBodies).toEqual([{ accountEnabled: false }]);
        const row = await rowOf(agent.id);
        expect(row.state).toBe('DISABLED');
        expect(row.disabledAt).not.toBeNull();
        expect(identities.get(row.entraObjectId!)!.accountEnabled).toBe(false);
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'AGENT_ENTRA_IDENTITY_DISABLED', entityId: agent.id } })).toBe(1);
        // A disabled identity can still be removed; nothing is offered but that.
        const page = await getAgentEntraIdentity(ctxFor(T1), agent.id);
        expect(page).toMatchObject({ agentRetired: true, offers: { register: false, remove: true, retryDisable: false } });
        expect((await removeAgentEntraIdentity(ctxFor(T1), agent.id)).state).toBe('DELETED');
    });

    it('a disable Graph refuses never undoes the retirement, leaves the row ACTIVE, and is offered for retry', async () => {
        const agent = await newAgent(`Unconfirmed ${SUITE}`);
        await registerAgentWithAgent365(ctxFor(T1), agent.id);
        patchStatus = 503;
        const result = await retireRegisteredAgent(ctxFor(T1), agent.id);
        expect(result.entraIdentity).toBe('FAILED');
        expect((await prisma.registeredAgent.findUniqueOrThrow({ where: { id: agent.id } })).status).toBe('RETIRED');
        expect((await rowOf(agent.id)).state).toBe('ACTIVE');
        expect((await getAgentEntraIdentity(ctxFor(T1), agent.id)).offers.retryDisable).toBe(true);

        expect(await reasonOf(retryRetirementDisable(ctxFor(T1), agent.id))).toBe('DISABLE_NOT_CONFIRMED');
        patchStatus = null;
        expect(await reasonOf(retryRetirementDisable(ctxFor(T1, 'READER'), agent.id))).toBe('ForbiddenError');
        expect(await reasonOf(retryRetirementDisable(ctxFor(T1, 'OWNER', { apiKeyId: 'key_1' }), agent.id))).toBe('AGENT_365_PERSON_ONLY');
        const retried = await retryRetirementDisable(ctxFor(T1), agent.id);
        expect(retried.state).toBe('DISABLED');
        expect(await reasonOf(retryRetirementDisable(ctxFor(T1), agent.id))).toBe('NO_ACTIVE_IDENTITY');
    });

    it('records an identity already gone from Entra as DELETED', async () => {
        const agent = await newAgent(`Gone ${SUITE}`);
        await registerAgentWithAgent365(ctxFor(T1), agent.id);
        identities.delete((await rowOf(agent.id)).entraObjectId!);
        expect((await retireRegisteredAgent(ctxFor(T1), agent.id)).entraIdentity).toBe('ALREADY_GONE');
        expect((await rowOf(agent.id)).state).toBe('DELETED');
    });

    it('does nothing for an agent with no identity, and refuses the retry on a live agent', async () => {
        const agent = await newAgent(`Plain ${SUITE}`);
        expect(await reasonOf(retryRetirementDisable(ctxFor(T1), agent.id))).toBe('AGENT_NOT_RETIRED');
        expect((await retireRegisteredAgent(ctxFor(T1), agent.id)).entraIdentity).toBe('NO_IDENTITY');
        expect(patchBodies).toHaveLength(0);
    });
});
