/**
 * Admission for a host consumer — the principal SAP Joule arrives as (#3861).
 *
 * The assertions that matter are the pairs. A Joule-shaped request is admitted;
 * the SAME request presented as a PEER is still refused without a receipt. A
 * consumer is admitted; the same consumer revoked, killed, over quota, or in
 * another tenant is refused with its OWN named reason, because one generic
 * refusal would make these five indistinguishable in an audit row.
 */
import crypto from 'node:crypto';

import { PrismaClient } from '@prisma/client';

// `env` is validated once at import, so setting `process.env` in a hook comes
// too late. The repo's shape for this is a Proxy over the real module, which
// keeps every other variable genuine and lets these two move per test.
const envOverride: { flag: string | undefined; secret: string | undefined } = {
    flag: '1',
    secret: undefined,
};
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env');
    return {
        ...actual,
        env: new Proxy(actual.env as Record<string, unknown>, {
            get: (target, prop) => {
                if (prop === 'A2A_HOST_CONSUMERS') return envOverride.flag;
                if (prop === 'A2A_HOST_CONSUMER_TOKEN_SECRET') return envOverride.secret;
                return Reflect.get(target, prop);
            },
        }),
    };
});

import { prismaTestClient, resetDatabase } from '../helpers/db';
import { API_MUTATION_LIMIT, API_READ_LIMIT, clearAllRateLimits } from '@/lib/security/rate-limit';
import { buildSystemContext } from '@/app-layer/context-system';
import { makeRequestContext } from '../helpers/make-context';
import {
    createHostConsumer,
    listHostConsumers,
    revokeHostConsumer,
    rotateHostConsumerSecret,
} from '@/app-layer/usecases/a2a-host-consumers';
import { registerWorkflow } from '@/lib/agentic/workflow-registry';
import {
    engageHostConsumerKill,
    liftHostConsumerKill,
    listHostConsumerKills,
    resolveHostConsumerKill,
} from '@/app-layer/usecases/a2a-host-consumer-kill';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    generateHostConsumerCredentials,
    mintHostConsumerToken,
} from '@/lib/agentic/a2a/host-consumer';
import { tryAdmitHostConsumer } from '@/app-layer/usecases/a2a-host-consumer-admission';
import { issueHostConsumerToken } from '@/app-layer/usecases/a2a-host-consumer-token';
import { A2A_WITHHELD_ANSWER_TEXT } from '@/app-layer/usecases/a2a-run-answer';

const prisma: PrismaClient = prismaTestClient();

const T1 = 'hc-tenant-one';
const T2 = 'hc-tenant-two';
const TENANTS = [T1, T2];
// Generated, not written down. A literal here is a "hardcoded password" to
// `detect-secrets.sh` — correctly, since it cannot tell a fixture from a
// credential — and an allowlist pragma would be the weaker fix: this way there
// is no secret-shaped string in the repo at all, and each run signs with its own.
const SECRET = crypto.randomBytes(24).toString('hex');

const world: Record<
    string,
    { consumerId: string; clientId: string; clientSecret: string; agentId: string; ownerUserId: string }
> = {};

/**
 * The SYSTEM context, as `handleInboundA2a` builds for itself — the inbound
 * endpoint has no session behind it, so a test using anything else would be
 * exercising a context production never has.
 *
 * A correction worth keeping, because I recorded the wrong reason for this
 * once: an earlier version of this helper called
 * `makeRequestContext({ tenantId, ... })` and read NOTHING through
 * `runInTenantContext`, and I attributed that to the user having no
 * membership. It was not. `makeRequestContext(role, overrides)` takes TWO
 * POSITIONAL arguments, so passing one object made the object the `role` and
 * left `tenantId` at its default `'tenant-1'` — the reads were scoped to a
 * tenant that does not exist here. Mis-calling a helper looks exactly like an
 * RLS refusal from the outside, and the only tell was that a raw read saw the
 * rows.
 */
function ctxFor(tenantId: string) {
    return buildSystemContext({ tenantId, tenantSlug: tenantId, job: 'a2a-inbound-test' });
}

async function seed(tenantId: string, enabled: boolean): Promise<void> {
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId } });
    const user = await prisma.user.create({
        data: { email: `owner@${tenantId}.test`, name: 'Owner', passwordHash: 'x' },
    });
    const sys = await prisma.aiSystem.create({ data: { tenantId, name: 'sys' } });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId,
            aiSystemId: sys.id,
            name: 'receiver',
            autonomyLevel: 1,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: user.id,
        },
    });
    await prisma.tenantMembership.create({
        data: { tenantId, userId: user.id, role: 'OWNER', status: 'ACTIVE' },
    });
    await prisma.tenantSecuritySettings.create({
        data: { tenantId, a2aHostConsumersEnabled: enabled },
    });
    const creds = generateHostConsumerCredentials();
    const consumer = await prisma.hostConsumer.create({
        data: {
            tenantId,
            name: 'Joule',
            clientId: creds.clientId,
            clientSecretHash: creds.secretHash,
            clientSecretPrefix: creds.secretPrefix,
            receivingAgentId: agent.id,
            workflowKeys: ['sap-transaction-review'],
            ownerUserId: user.id,
            createdByUserId: user.id,
        },
    });
    world[tenantId] = {
        consumerId: consumer.id,
        clientId: creds.clientId,
        clientSecret: creds.secretPlaintext,
        agentId: agent.id,
        ownerUserId: user.id,
    };
}

function tokenFor(tenantId: string, over: Partial<{ hostConsumerId: string; tenantId: string }> = {}) {
    const w = world[tenantId];
    const minted = mintHostConsumerToken(
        {
            tenantId: over.tenantId ?? tenantId,
            hostConsumerId: over.hostConsumerId ?? w.consumerId,
            receivingAgentId: w.agentId,
            workflowKeys: ['sap-transaction-review'],
        },
        { secret: SECRET },
    );
    if (!minted.ok) throw new Error('mint failed');
    return minted.token;
}

beforeAll(async () => {
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await resetDatabase(prisma);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    // `User` and `Tenant` deliberately SURVIVE a reset so fixtures can, so a
    // second run of this file collides on `User_emailHash_key` unless its own
    // users are cleared by hand. That is the #3801 class, and it bit this
    // fixture on its first re-run. Deleted by the lookup hash because the
    // column is hashed, not by the address.
    await prisma.user.deleteMany({
        where: { emailHash: { in: TENANTS.map((t) => hashForLookup(`owner@${t}.test`)) } },
    });
    await seed(T1, true);
    await seed(T2, true);
});

afterAll(async () => {
    await prisma.$disconnect();
});

beforeEach(() => {
    envOverride.flag = '1';
    envOverride.secret = SECRET;
});

afterEach(async () => {
    await prisma.hostConsumerKillSwitch.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.hostConsumerMessage.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.hostConsumer.updateMany({
        where: { tenantId: { in: TENANTS } },
        data: { revokedAt: null, status: 'ACTIVE', inboundMessagesPerHour: 60 },
    });
    await prisma.tenantSecuritySettings.updateMany({
        where: { tenantId: { in: TENANTS } },
        data: { a2aHostConsumersEnabled: true },
    });
});

describe('a Joule-shaped request is admitted', () => {
    it('admits a bearer with NO receipt header and nothing Inflect-specific', async () => {
        const got = await tryAdmitHostConsumer(ctxFor(T1), {
            authorization: `Bearer ${tokenFor(T1)}`,
        });
        expect(got.kind).toBe('ADMITTED');
        if (got.kind !== 'ADMITTED') return;
        expect(got.consumer.id).toBe(world[T1].consumerId);
        expect(got.consumer.receivingAgentId).toBe(world[T1].agentId);
        // The accountable person a run will carry the authority of.
        expect(got.consumer.ownerUserId).toBe(world[T1].ownerUserId);
    });

    it('decides on the ROW, not on the token claims', async () => {
        // The token says one allowlist; the row is narrowed after it was
        // minted. The narrowing must take effect at once rather than at the
        // token's expiry — which is the reason the token is not trusted for
        // authorization.
        const token = tokenFor(T1);
        await prisma.hostConsumer.update({
            where: { id: world[T1].consumerId },
            data: { workflowKeys: [] },
        });
        const got = await tryAdmitHostConsumer(ctxFor(T1), { authorization: `Bearer ${token}` });
        expect(got.kind).toBe('ADMITTED');
        if (got.kind !== 'ADMITTED') return;
        expect(got.consumer.workflowKeys).toEqual([]);
        expect(got.claims.workflowKeys).toEqual(['sap-transaction-review']);
        await prisma.hostConsumer.update({
            where: { id: world[T1].consumerId },
            data: { workflowKeys: ['sap-transaction-review'] },
        });
    });
});

describe('a non-token bearer is left to the peer path', () => {
    it.each([
        ['a peer credential', 'iflp_deadbeefdeadbeefdeadbeef'],
        ['an api key', 'iflk_deadbeefdeadbeef'],
        ['empty', ''],
        ['two segments', 'aaa.bbb'],
    ])('%s is NOT_A_HOST_TOKEN', async (_label, bearer) => {
        const got = await tryAdmitHostConsumer(ctxFor(T1), { authorization: `Bearer ${bearer}` });
        expect(got.kind).toBe('NOT_A_HOST_TOKEN');
    });

    it('is NOT_A_HOST_TOKEN with no header at all', async () => {
        expect((await tryAdmitHostConsumer(ctxFor(T1), { authorization: null })).kind).toBe('NOT_A_HOST_TOKEN');
        expect((await tryAdmitHostConsumer(ctxFor(T1), { authorization: undefined })).kind).toBe('NOT_A_HOST_TOKEN');
    });

    it('leaves a peer credential alone even with NO token secret configured', async () => {
        // The reason `looksLikeAToken` exists. Without it, a deployment with
        // the flag on and no secret would answer TOKEN_SECRET_NOT_CONFIGURED
        // to every bearer and break peer traffic that has nothing to do with
        // host consumers.
        envOverride.secret = undefined;
        const got = await tryAdmitHostConsumer(ctxFor(T1), {
            authorization: 'Bearer iflp_deadbeefdeadbeefdeadbeef',
        });
        expect(got.kind).toBe('NOT_A_HOST_TOKEN');
    });
});

describe('each refusal is its own named reason', () => {
    it('refuses an unknown consumer', async () => {
        const got = await tryAdmitHostConsumer(ctxFor(T1), {
            authorization: `Bearer ${tokenFor(T1, { hostConsumerId: 'no-such-consumer' })}`,
        });
        expect(got).toMatchObject({ kind: 'REFUSED', reason: 'UNKNOWN_HOST_CONSUMER' });
    });

    it('refuses an expired token', async () => {
        const token = tokenFor(T1);
        const got = await tryAdmitHostConsumer(ctxFor(T1), {
            authorization: `Bearer ${token}`,
            now: new Date(Date.now() + 60 * 60 * 1000),
        });
        expect(got).toMatchObject({ kind: 'REFUSED', reason: 'TOKEN_EXPIRED' });
    });

    it('refuses a revoked consumer', async () => {
        const token = tokenFor(T1);
        await prisma.hostConsumer.update({
            where: { id: world[T1].consumerId },
            data: { revokedAt: new Date() },
        });
        const got = await tryAdmitHostConsumer(ctxFor(T1), { authorization: `Bearer ${token}` });
        expect(got).toMatchObject({ kind: 'REFUSED', reason: 'HOST_CONSUMER_REVOKED' });
    });

    it('refuses a killed consumer, and admits again once lifted', async () => {
        const token = tokenFor(T1);
        const kill = await prisma.hostConsumerKillSwitch.create({
            data: {
                tenantId: T1,
                hostConsumerId: world[T1].consumerId,
                reason: 'incident 42',
                engagedByUserId: 'someone',
            },
        });
        expect(await tryAdmitHostConsumer(ctxFor(T1), { authorization: `Bearer ${token}` })).toMatchObject({
            kind: 'REFUSED',
            reason: 'HOST_CONSUMER_KILLED',
        });
        // The SAME token works again after the kill is lifted — which is the
        // evidence that the kill is read per request rather than at mint.
        await prisma.hostConsumerKillSwitch.update({
            where: { id: kill.id },
            data: { liftedAt: new Date(), liftedByUserId: 'someone', liftReason: 'resolved' },
        });
        expect((await tryAdmitHostConsumer(ctxFor(T1), { authorization: `Bearer ${token}` })).kind).toBe('ADMITTED');
    });

    it('refuses over quota, counting only the last hour', async () => {
        await prisma.hostConsumer.update({
            where: { id: world[T1].consumerId },
            data: { inboundMessagesPerHour: 2 },
        });
        const mk = (createdAt: Date, n: string) =>
            prisma.hostConsumerMessage.create({
                data: {
                    tenantId: T1,
                    hostConsumerId: world[T1].consumerId,
                    clientId: world[T1].clientId,
                    tokenJti: n,
                    body: 'v1:x',
                    bodyDigest: 'a'.repeat(64),
                },
            });
        await mk(new Date(), 'j1');
        expect((await tryAdmitHostConsumer(ctxFor(T1), { authorization: `Bearer ${tokenFor(T1)}` })).kind).toBe(
            'ADMITTED',
        );
        await mk(new Date(), 'j2');
        expect(await tryAdmitHostConsumer(ctxFor(T1), { authorization: `Bearer ${tokenFor(T1)}` })).toMatchObject({
            kind: 'REFUSED',
            reason: 'HOST_CONSUMER_QUOTA',
        });
    });

    it('refuses when the tenant has not enabled host consumers', async () => {
        const token = tokenFor(T1);
        await prisma.tenantSecuritySettings.update({
            where: { tenantId: T1 },
            data: { a2aHostConsumersEnabled: false },
        });
        expect(await tryAdmitHostConsumer(ctxFor(T1), { authorization: `Bearer ${token}` })).toMatchObject({
            kind: 'REFUSED',
            reason: 'HOST_CONSUMERS_DISABLED',
        });
    });
});

describe('two tenants', () => {
    it("admits nothing in another tenant with tenant one's token", async () => {
        const token = tokenFor(T1);
        const got = await tryAdmitHostConsumer(ctxFor(T2), { authorization: `Bearer ${token}` });
        expect(got).toMatchObject({ kind: 'REFUSED', reason: 'UNKNOWN_HOST_CONSUMER' });
    });

    it("refuses a token naming tenant two's id but tenant one's consumer", async () => {
        const forged = tokenFor(T1, { tenantId: T2 });
        expect(await tryAdmitHostConsumer(ctxFor(T1), { authorization: `Bearer ${forged}` })).toMatchObject({
            kind: 'REFUSED',
            reason: 'UNKNOWN_HOST_CONSUMER',
        });
    });
});

describe('the token endpoint (#3861)', () => {
    const exchange = (tenantId: string, over: Partial<{ grantType: string; clientId: string; clientSecret: string }> = {}) =>
        issueHostConsumerToken({
            tenantSlug: tenantId,
            grantType: over.grantType ?? 'client_credentials',
            clientId: over.clientId ?? world[tenantId].clientId,
            clientSecret: over.clientSecret ?? world[tenantId].clientSecret,
        });

    it('ROUND TRIP: a token it issues is one admission accepts', async () => {
        // The assertion that makes the two halves one feature. Either side can
        // be green alone while the pair is broken — a mint the verify refuses.
        const issued = await exchange(T1);
        expect(issued.ok).toBe(true);
        if (!issued.ok) return;
        expect(issued.tokenType).toBe('Bearer');
        expect(issued.expiresIn).toBe(900);

        const admitted = await tryAdmitHostConsumer(ctxFor(T1), {
            authorization: `Bearer ${issued.accessToken}`,
        });
        expect(admitted.kind).toBe('ADMITTED');
        if (admitted.kind !== 'ADMITTED') return;
        expect(admitted.consumer.id).toBe(world[T1].consumerId);
    });

    it('refuses an unknown client and a wrong secret with DIFFERENT audit reasons', async () => {
        // Indistinguishable to the caller by design — both are `invalid_client`
        // at the route — but the usecase names which, so an audit row can.
        expect(await exchange(T1, { clientId: 'ifhc_nosuchclient' })).toMatchObject({
            ok: false,
            reason: 'UNKNOWN_CLIENT',
        });
        // Generated, not written: a literal reads as a hardcoded credential to
        // `detect-secrets.sh`, and a random wrong secret is the better test
        // anyway — it cannot accidentally be the right one.
        expect(await exchange(T1, { clientSecret: crypto.randomBytes(24).toString('hex') })).toMatchObject({
            ok: false,
            reason: 'BAD_CLIENT_SECRET',
        });
    });

    it('names an unsupported grant rather than blaming the client', async () => {
        // A destination misconfigured for `password` should learn that, not be
        // told its credentials are bad.
        expect(await exchange(T1, { grantType: 'password' })).toMatchObject({
            ok: false,
            reason: 'UNSUPPORTED_GRANT_TYPE',
        });
        expect(await exchange(T1, { grantType: '' })).toMatchObject({
            ok: false,
            reason: 'UNSUPPORTED_GRANT_TYPE',
        });
    });

    it('refuses missing credentials without reaching the database', async () => {
        expect(await exchange(T1, { clientId: '' })).toMatchObject({
            ok: false,
            reason: 'MISSING_CLIENT_CREDENTIALS',
        });
        expect(await exchange(T1, { clientSecret: '' })).toMatchObject({
            ok: false,
            reason: 'MISSING_CLIENT_CREDENTIALS',
        });
    });

    it('will not issue a token to a KILLED consumer', async () => {
        // The window property: admission already refuses a killed consumer, so
        // this stops a kill from leaving fifteen minutes in which fresh tokens
        // are still being minted for a principal someone has stopped.
        await prisma.hostConsumerKillSwitch.create({
            data: {
                tenantId: T1,
                hostConsumerId: world[T1].consumerId,
                reason: 'incident 7',
                engagedByUserId: 'someone',
            },
        });
        expect(await exchange(T1)).toMatchObject({ ok: false, reason: 'HOST_CONSUMER_KILLED' });
    });

    it('will not issue a token to a revoked consumer', async () => {
        await prisma.hostConsumer.update({
            where: { id: world[T1].consumerId },
            data: { revokedAt: new Date() },
        });
        expect(await exchange(T1)).toMatchObject({ ok: false, reason: 'HOST_CONSUMER_REVOKED' });
    });

    it('will not issue a token when the tenant has not enabled host consumers', async () => {
        await prisma.tenantSecuritySettings.update({
            where: { tenantId: T1 },
            data: { a2aHostConsumersEnabled: false },
        });
        expect(await exchange(T1)).toMatchObject({ ok: false, reason: 'HOST_CONSUMERS_DISABLED' });
    });

    it('fails closed with no signing secret', async () => {
        envOverride.secret = undefined;
        expect(await exchange(T1)).toMatchObject({ ok: false, reason: 'TOKEN_SECRET_NOT_CONFIGURED' });
    });

    it('refuses an unknown tenant', async () => {
        expect(
            await issueHostConsumerToken({
                tenantSlug: 'no-such-tenant-at-all',
                grantType: 'client_credentials',
                clientId: 'ifhc_x',
                clientSecret: 'y',
            }),
        ).toMatchObject({ ok: false, reason: 'UNKNOWN_TENANT' });
    });

    it("will not mint tenant one's consumer a token from tenant two's slug", async () => {
        expect(await exchange(T2, { clientId: world[T1].clientId, clientSecret: world[T1].clientSecret })).toMatchObject({
            ok: false,
            reason: 'UNKNOWN_CLIENT',
        });
    });
});

describe('managing a host consumer (#3861)', () => {
    const WF = 'host-consumer-management-test-wf';

    /** A person with the register key — what the usecases require. */
    const adminCtx = (tenantId: string) =>
        makeRequestContext('OWNER', { tenantId, userId: world[tenantId].ownerUserId });

    beforeAll(() => {
        registerWorkflow({
            key: WF,
            name: 'Host consumer management test',
            description: 'A workflow a host consumer may be allowed to name.',
            steps: [],
        });
    });

    const create = (tenantId: string, over: Record<string, unknown> = {}) =>
        createHostConsumer(adminCtx(tenantId), {
            name: 'Acme Joule',
            ownerUserId: world[tenantId].ownerUserId,
            receivingAgentId: world[tenantId].agentId,
            workflowKeys: [WF],
            ...over,
        });

    it('hands back the secret ONCE and stores only its hash', async () => {
        const made = await create(T1);
        expect(made.clientSecret).toMatch(/^[0-9a-f]{48}$/);
        expect(made.consumer.clientId.startsWith('ifhc_')).toBe(true);

        const row = await prisma.hostConsumer.findUniqueOrThrow({
            where: { id: made.consumer.id },
            select: { clientSecretHash: true, clientSecretPrefix: true },
        });
        // The row holds a hash, not the secret — and the listing never carries
        // either, only the displayed prefix.
        expect(row.clientSecretHash).not.toBe(made.clientSecret);
        expect(row.clientSecretHash).toMatch(/^[0-9a-f]{64}$/);
        expect(made.consumer.clientSecretPrefix).toBe(row.clientSecretPrefix);
        const listed = await listHostConsumers(adminCtx(T1));
        expect(JSON.stringify(listed)).not.toContain(made.clientSecret);
        expect(JSON.stringify(listed)).not.toContain(row.clientSecretHash);
        await prisma.hostConsumer.delete({ where: { id: made.consumer.id } });
    });

    it('refuses without the register key, and refuses an API key outright', async () => {
        await expect(
            createHostConsumer(
                makeRequestContext('READER', { tenantId: T1, userId: world[T1].ownerUserId }),
                { name: 'x', ownerUserId: world[T1].ownerUserId, receivingAgentId: world[T1].agentId, workflowKeys: [WF] },
            ),
        ).rejects.toThrow(/admin.agent_registry/);

        // A credential that admits an external system is issued by a person who
        // can be named in the audit row, never by a token that cannot.
        await expect(
            createHostConsumer(
                makeRequestContext('OWNER', {
                    tenantId: T1,
                    userId: world[T1].ownerUserId,
                    apiKeyId: 'key-1',
                }),
                { name: 'x', ownerUserId: world[T1].ownerUserId, receivingAgentId: world[T1].agentId, workflowKeys: [WF] },
            ),
        ).rejects.toThrow(/not by an API key/);
    });

    it('refuses an unknown workflow, an unknown agent and a non-member owner', async () => {
        await expect(create(T1, { workflowKeys: ['no-such-workflow-at-all'] })).rejects.toThrow(/Unknown workflow/);
        await expect(create(T1, { receivingAgentId: 'no-such-agent' })).rejects.toThrow(/does not exist in this tenant/);
        // The owner matters because the RUN carries their authority.
        await expect(create(T1, { ownerUserId: world[T2].ownerUserId })).rejects.toThrow(/active member/);
    });

    it('refuses an empty allowlist — deny by default', async () => {
        await expect(create(T1, { workflowKeys: [] })).rejects.toThrow();
    });

    it('ROTATE keeps the client id and kills the old secret at the token endpoint', async () => {
        const made = await create(T1);
        const rotated = await rotateHostConsumerSecret(adminCtx(T1), made.consumer.id);
        // Same id, so a BTP destination changes a secret rather than being rewritten.
        expect(rotated.consumer.clientId).toBe(made.consumer.clientId);
        expect(rotated.clientSecret).not.toBe(made.clientSecret);

        const withOld = await issueHostConsumerToken({
            tenantSlug: T1,
            grantType: 'client_credentials',
            clientId: made.consumer.clientId,
            clientSecret: made.clientSecret,
        });
        expect(withOld).toMatchObject({ ok: false, reason: 'BAD_CLIENT_SECRET' });

        const withNew = await issueHostConsumerToken({
            tenantSlug: T1,
            grantType: 'client_credentials',
            clientId: rotated.consumer.clientId,
            clientSecret: rotated.clientSecret,
        });
        expect(withNew.ok).toBe(true);
        await prisma.hostConsumer.delete({ where: { id: made.consumer.id } });
    });

    it('REVOKE stops new tokens AND a token already issued', async () => {
        const made = await create(T1);
        const issued = await issueHostConsumerToken({
            tenantSlug: T1,
            grantType: 'client_credentials',
            clientId: made.consumer.clientId,
            clientSecret: made.clientSecret,
        });
        if (!issued.ok) throw new Error('expected a token');

        await revokeHostConsumer(adminCtx(T1), made.consumer.id);

        // No new tokens…
        expect(
            await issueHostConsumerToken({
                tenantSlug: T1,
                grantType: 'client_credentials',
                clientId: made.consumer.clientId,
                clientSecret: made.clientSecret,
            }),
        ).toMatchObject({ ok: false, reason: 'HOST_CONSUMER_REVOKED' });

        // …and the one already in the wild stops at the next request, which is
        // the whole argument for a stateless token (R26).
        expect(
            await tryAdmitHostConsumer(ctxFor(T1), { authorization: `Bearer ${issued.accessToken}` }),
        ).toMatchObject({ kind: 'REFUSED', reason: 'HOST_CONSUMER_REVOKED' });

        await expect(revokeHostConsumer(adminCtx(T1), made.consumer.id)).rejects.toThrow(/already revoked/);
        await expect(rotateHostConsumerSecret(adminCtx(T1), made.consumer.id)).rejects.toThrow(/cannot be rotated/);
        await prisma.hostConsumer.delete({ where: { id: made.consumer.id } });
    });

    it("cannot manage another tenant's consumer", async () => {
        await expect(rotateHostConsumerSecret(adminCtx(T2), world[T1].consumerId)).rejects.toThrow(/not found/);
        await expect(revokeHostConsumer(adminCtx(T2), world[T1].consumerId)).rejects.toThrow(/not found/);
    });
});

describe('the per-consumer kill switch (#3861)', () => {
    const opCtx = (tenantId: string) =>
        makeRequestContext('OWNER', { tenantId, userId: world[tenantId].ownerUserId });

    it('STOPS BOTH DOORS: no new tokens, and live ones refused', async () => {
        // R26 rests on exactly this. A stateless token cannot be revoked
        // individually, so the kill has to stop the token endpoint AND the
        // boundary — otherwise a stopped consumer keeps working for fifteen
        // minutes, or keeps being handed fresh tokens.
        const issued = await issueHostConsumerToken({
            tenantSlug: T1,
            grantType: 'client_credentials',
            clientId: world[T1].clientId,
            clientSecret: world[T1].clientSecret,
        });
        if (!issued.ok) throw new Error('expected a token');

        await engageHostConsumerKill(opCtx(T1), world[T1].consumerId, { reason: 'incident 11' });

        expect(
            await issueHostConsumerToken({
                tenantSlug: T1,
                grantType: 'client_credentials',
                clientId: world[T1].clientId,
                clientSecret: world[T1].clientSecret,
            }),
        ).toMatchObject({ ok: false, reason: 'HOST_CONSUMER_KILLED' });

        expect(
            await tryAdmitHostConsumer(ctxFor(T1), { authorization: `Bearer ${issued.accessToken}` }),
        ).toMatchObject({ kind: 'REFUSED', reason: 'HOST_CONSUMER_KILLED' });

        // And lifting restores both, with the SAME token — the evidence that
        // neither door caches the predicate.
        await liftHostConsumerKill(opCtx(T1), world[T1].consumerId, { liftReason: 'resolved' });
        expect((await tryAdmitHostConsumer(ctxFor(T1), { authorization: `Bearer ${issued.accessToken}` })).kind).toBe(
            'ADMITTED',
        );
        expect(
            (
                await issueHostConsumerToken({
                    tenantSlug: T1,
                    grantType: 'client_credentials',
                    clientId: world[T1].clientId,
                    clientSecret: world[T1].clientSecret,
                })
            ).ok,
        ).toBe(true);
    });

    it('is idempotent — pressing stop twice says it is stopped', async () => {
        const first = await engageHostConsumerKill(opCtx(T1), world[T1].consumerId, { reason: 'twice' });
        expect(first.alreadyInForce).toBe(false);
        const second = await engageHostConsumerKill(opCtx(T1), world[T1].consumerId, { reason: 'twice again' });
        expect(second.alreadyInForce).toBe(true);
        expect(second.id).toBe(first.id);
        // The partial unique index is the authority, so there is still one.
        expect(await prisma.hostConsumerKillSwitch.count({ where: { tenantId: T1, liftedAt: null } })).toBe(1);
    });

    it('refuses a kill with no stated reason, in both directions', async () => {
        await expect(engageHostConsumerKill(opCtx(T1), world[T1].consumerId, {})).rejects.toThrow(/required/);
        await expect(
            engageHostConsumerKill(opCtx(T1), world[T1].consumerId, { reason: '   ' }),
        ).rejects.toThrow(/required/);
        await engageHostConsumerKill(opCtx(T1), world[T1].consumerId, { reason: 'has one' });
        await expect(liftHostConsumerKill(opCtx(T1), world[T1].consumerId, {})).rejects.toThrow(/required/);
    });

    it('is lifted by a person, never by an API key', async () => {
        await engageHostConsumerKill(opCtx(T1), world[T1].consumerId, { reason: 'incident 12' });
        await expect(
            liftHostConsumerKill(
                makeRequestContext('OWNER', { tenantId: T1, userId: world[T1].ownerUserId, apiKeyId: 'key-9' }),
                world[T1].consumerId,
                { liftReason: 'by a token' },
            ),
        ).rejects.toThrow(/not by an API key/);
        // Still stopped.
        expect(await resolveHostConsumerKill(ctxFor(T1), world[T1].consumerId)).not.toBeNull();
    });

    it('refuses to lift when nothing is in force, and to kill an unknown consumer', async () => {
        await expect(
            liftHostConsumerKill(opCtx(T1), world[T1].consumerId, { liftReason: 'nothing to lift' }),
        ).rejects.toThrow(/No kill is in force/);
        await expect(
            engageHostConsumerKill(opCtx(T1), 'no-such-consumer', { reason: 'x' }),
        ).rejects.toThrow(/not found/);
    });

    it('keeps the lifted kill as the record, and lists it', async () => {
        await engageHostConsumerKill(opCtx(T1), world[T1].consumerId, { reason: 'incident 13' });
        await liftHostConsumerKill(opCtx(T1), world[T1].consumerId, { liftReason: 'all clear' });
        const kills = await listHostConsumerKills(opCtx(T1), world[T1].consumerId);
        expect(kills.length).toBeGreaterThanOrEqual(1);
        // Lifting is an UPDATE stamping who and why, never a delete: the row is
        // the evidence that traffic was stopped between two timestamps.
        expect(kills[0]).toMatchObject({ liftedByUserId: world[T1].ownerUserId, liftReason: 'all clear' });
        expect(kills[0].engagedAt).toBeInstanceOf(Date);
    });

    it("cannot kill another tenant's consumer", async () => {
        await expect(
            engageHostConsumerKill(opCtx(T2), world[T1].consumerId, { reason: 'cross tenant' }),
        ).rejects.toThrow(/not found/);
    });
});

describe('a host consumer message, end to end (#5317)', () => {
    async function tasksGet(tenantId: string, taskId: string, rpcId: string, token = tokenFor(tenantId)) {
        const { handleInboundA2a } = await import('@/app-layer/usecases/a2a-inbound');
        return handleInboundA2a({
            tenantSlug: tenantId,
            authorization: `Bearer ${token}`,
            receiptHeader: null,
            body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method: 'tasks/get', params: { id: taskId } }),
            requestId: `req-${rpcId}`,
        });
    }

    beforeAll(async () => {
        await prisma.tenantSecuritySettings.updateMany({
            where: { tenantId: T1 },
            data: { agentMonthlyTokenBudget: 100_000, agentMaxConcurrentRuns: 5 },
        });
    });

    it('a follow-up on an EMPTY_CATALOGUE run reports it over, not "still running"', async () => {
        const run = await prisma.workflowRun.create({
            data: {
                tenantId: T1,
                workflowKey: 'sap-transaction-review',
                status: 'EMPTY_CATALOGUE',
                inboundHostConsumerId: world[T1].consumerId,
                inboundHostMessageId: 'hc-msg-origin',
            },
        });
        const res = await tasksGet(T1, run.id, 'rpc-empty');
        expect(res.status).toBe(200);
        const text = JSON.parse(res.body).result.status.message.parts[0].text as string;
        expect(text).not.toMatch(/still running/);
    });

    it('a v1.0 GetTask is answered as v1.0\'s Task; the same task under v0.3 is unchanged (#6149)', async () => {
        const { handleInboundA2a } = await import('@/app-layer/usecases/a2a-inbound');
        const run = await prisma.workflowRun.create({
            data: {
                tenantId: T1,
                workflowKey: 'sap-transaction-review',
                status: 'COMPLETED',
                inboundHostConsumerId: world[T1].consumerId,
                inboundHostMessageId: 'hc-msg-v1-wire',
            },
        });
        const v1 = await handleInboundA2a({
            tenantSlug: T1,
            authorization: `Bearer ${tokenFor(T1)}`,
            receiptHeader: null,
            protocolVersion: '1.0',
            // `tenant` as a strict client sends it: the interface's own.
            body: JSON.stringify({ jsonrpc: '2.0', id: 'rpc-v1-get', method: 'GetTask', params: { tenant: T1, id: run.id } }),
            requestId: 'req-v1-get',
        });
        expect(v1.status).toBe(200);
        const task = JSON.parse(v1.body).result;
        expect({
            kind: task.kind,
            state: task.status.state,
            role: task.status.message.role,
            part: Object.keys(task.status.message.parts[0]),
            artifactPart: Object.keys(task.artifacts[0].parts[0]),
        }).toEqual({ kind: undefined, state: 'TASK_STATE_COMPLETED', role: 'ROLE_AGENT', part: ['text'], artifactPart: ['data'] });
        const v03 = await tasksGet(T1, run.id, 'rpc-v03-get');
        expect(JSON.parse(v03.body).result).toMatchObject({ kind: 'task', status: { state: 'completed', message: { role: 'agent' } } });
    });

    it('an answer the egress guard flags is withheld with its WORDS, in every shape a host reads it', async () => {
        const { handleInboundA2a } = await import('@/app-layer/usecases/a2a-inbound');
        // A key SHAPE minted here, so no such string is in the repository.
        const secret = ['AK', 'IA'].join('') + crypto.randomBytes(16).reduce((k, b) => k + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[b % 32], '');
        const settledRun = async (key: string, answer: string) => {
            const run = await prisma.workflowRun.create({
                data: {
                    tenantId: T1,
                    workflowKey: 'sap-transaction-review',
                    status: 'COMPLETED',
                    inboundHostConsumerId: world[T1].consumerId,
                    inboundHostMessageId: `hc-msg-${key}`,
                },
            });
            await prisma.aiDecisionLog.create({
                data: {
                    tenantId: T1,
                    feature: 'agentic-run:sap-transaction-review',
                    provider: 'anthropic',
                    inputDigest: `digest-${key}`,
                    outputSummary: answer,
                    sessionRef: run.id,
                },
            });
            return run.id;
        };
        const read = async (method: string, id: string, rpcId: string, protocolVersion: string | null) => {
            const res = await handleInboundA2a({
                tenantSlug: T1,
                authorization: `Bearer ${tokenFor(T1)}`,
                receiptHeader: null,
                protocolVersion,
                body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method, params: { id } }),
                requestId: `req-${rpcId}`,
            });
            expect(res.status).toBe(200);
            return res.stream ? new Response(res.stream).text() : res.body;
        };

        const leaking = await settledRun('leaking', `Document 4500012345 carries the reference ${secret}.`);
        const reads = [
            ['tasks/get', null, 'completed'],
            ['GetTask', '1.0', 'TASK_STATE_COMPLETED'],
            ['SubscribeToTask', '1.0', 'TASK_STATE_COMPLETED'],
        ] as const;
        for (const [method, version, state] of reads) {
            const body = await read(method, leaking, `rpc-leak-${method}`, version);
            // The key's own characters nowhere in the bytes that leave; the
            // task still says how it ended, and says that words were withheld.
            expect({ method, leaked: body.includes(secret) }).toEqual({ method, leaked: false });
            expect({ method, tells: body.includes(A2A_WITHHELD_ANSWER_TEXT), state: body.includes(`"${state}"`) }).toEqual({
                method,
                tells: true,
                state: true,
            });
        }

        // The control: an ordinary answer leaves whole, so nothing above is a
        // guard that withholds everything.
        const ordinary = 'Document 4500012345 breaches CTL-SOD-01: creator and approver are the same user.';
        const clean = await read('tasks/get', await settledRun('clean', ordinary), 'rpc-clean', null);
        expect(JSON.parse(clean).result.status.message.parts[0].text).toBe(ordinary);
    });

    it('a write failure that is not a unique violation is thrown, not answered REPLAY', async () => {
        // A real non-unique database failure: a trigger refusing every insert
        // into the message table, installed for this case only.
        await prisma.$executeRawUnsafe(
            'CREATE OR REPLACE FUNCTION hc_msg_test_fail() RETURNS trigger AS $f$ '
                + "BEGIN RAISE EXCEPTION 'hc-msg-test-outage'; END; $f$ LANGUAGE plpgsql",
        );
        await prisma.$executeRawUnsafe(
            'CREATE TRIGGER hc_msg_test_fail BEFORE INSERT ON "HostConsumerMessage" '
                + 'FOR EACH ROW EXECUTE FUNCTION hc_msg_test_fail()',
        );
        try {
            await expect(tasksGet(T1, 'no-such-run', 'rpc-outage')).rejects.toThrow(/hc-msg-test-outage/);
        } finally {
            await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS hc_msg_test_fail ON "HostConsumerMessage"');
            await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS hc_msg_test_fail()');
        }
    });

    it('a host consumer may not list tasks: tasks/list is a pinned peer\'s alone, and nothing is kept (#6122)', async () => {
        const { handleInboundA2a } = await import('@/app-layer/usecases/a2a-inbound');
        const before = await prisma.hostConsumerMessage.count({ where: { tenantId: T1 } });
        for (const [method, header] of [
            ['tasks/list', undefined],
            ['ListTasks', '1.0'],
        ] as const) {
            const res = await handleInboundA2a({
                tenantSlug: T1,
                authorization: `Bearer ${tokenFor(T1)}`,
                receiptHeader: null,
                body: JSON.stringify({ jsonrpc: '2.0', id: `rpc-${method}`, method, params: {} }),
                requestId: `req-list-${method}`,
                ...(header ? { protocolVersion: header } : {}),
            });
            expect({ method, status: res.status, outcome: res.outcome }).toEqual({
                method,
                status: 400,
                outcome: 'UnsupportedOperationError',
            });
        }
        expect(await prisma.hostConsumerMessage.count({ where: { tenantId: T1 } })).toBe(before);
    });

    it('streams its own task as SubscribeToTask, with no receipt, and is refused another consumer\'s (#6123)', async () => {
        const { handleInboundA2a } = await import('@/app-layer/usecases/a2a-inbound');
        const run = await prisma.workflowRun.create({
            data: {
                tenantId: T1,
                workflowKey: 'sap-transaction-review',
                status: 'COMPLETED',
                inboundHostConsumerId: world[T1].consumerId,
                inboundHostMessageId: 'hc-msg-stream-origin',
            },
        });
        const subscribe = (id: string, rpcId: string) =>
            handleInboundA2a({
                tenantSlug: T1,
                authorization: `Bearer ${tokenFor(T1)}`,
                receiptHeader: null,
                protocolVersion: '1.0',
                body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method: 'SubscribeToTask', params: { id } }),
                requestId: `req-${rpcId}`,
            });
        const res = await subscribe(run.id, 'rpc-sub');
        expect(res.status).toBe(200);
        expect(res.outcome).toBe('STREAMING');
        expect(res.headers['content-type']).toBe('text/event-stream');
        const text = await new Response(res.stream).text();
        // One event — the run has ended, so its first event is its last — and
        // no `id:` line: a host consumer has no key and gets no receipt.
        expect(text).not.toMatch(/^id:/m);
        const events = text.split('\n\n').filter((e) => e.startsWith('data: '));
        expect(events).toHaveLength(1);
        // A v1.0 `StreamResponse` (#6149): the oneof `{ task }`, the task in v1.0's shape.
        const result = JSON.parse(events[0].slice('data: '.length)).result;
        expect(Object.keys(result)).toEqual(['task']);
        expect(result.task).toMatchObject({ id: run.id, status: { state: 'TASK_STATE_COMPLETED' } });
        expect(result.task.kind).toBeUndefined();
        expect(typeof result.task.status.message.parts[0].text).toBe('string');

        const other = await prisma.workflowRun.create({
            data: { tenantId: T1, workflowKey: 'sap-transaction-review', status: 'COMPLETED' },
        });
        expect((await subscribe(other.id, 'rpc-sub-other')).outcome).toBe('TASK_NOT_FOUND');
    });

    it('gets no push: the push methods and a push configuration are refused, recording nothing (#6123)', async () => {
        const { handleInboundA2a } = await import('@/app-layer/usecases/a2a-inbound');
        const call = (body: Record<string, unknown>, protocolVersion: string | null, rpcId: string) =>
            handleInboundA2a({
                tenantSlug: T1,
                authorization: `Bearer ${tokenFor(T1)}`,
                receiptHeader: null,
                protocolVersion,
                body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, ...body }),
                requestId: `req-${rpcId}`,
            });
        const before = await prisma.hostConsumerMessage.count({ where: { tenantId: T1 } });
        const v1 = await call({ method: 'CreateTaskPushNotificationConfig', params: {} }, '1.0', 'rpc-push-v1');
        expect(v1).toMatchObject({ status: 400, outcome: 'PushNotificationNotSupportedError' });
        const v03 = await call(
            { method: 'tasks/pushNotificationConfig/get', params: { id: 'any-task' } },
            null,
            'rpc-push-v03',
        );
        expect(v03).toMatchObject({ status: 400, outcome: 'PushNotificationNotSupportedError' });
        const withConfig = await call(
            {
                method: 'message/send',
                params: {
                    message: {
                        kind: 'message',
                        messageId: 'm-push',
                        role: 'user',
                        parts: [{ kind: 'text', text: 'review' }],
                        metadata: { workflowKey: 'sap-transaction-review' },
                    },
                    configuration: { pushNotificationConfig: { url: 'https://host.example/push' } },
                },
            },
            null,
            'rpc-push-send',
        );
        expect(withConfig.outcome).toBe('PUSH_NOTIFICATION_REFUSED');
        expect(await prisma.hostConsumerMessage.count({ where: { tenantId: T1 } })).toBe(before);
    });

    it('the identical body under the identical token is still a REPLAY', async () => {
        const token = tokenFor(T1);
        await tasksGet(T1, 'nope', 'rpc-r', token);
        const second = await tasksGet(T1, 'nope', 'rpc-r', token);
        expect(second.status).toBe(409);
        expect(second.outcome).toBe('REPLAY');
    });
});

/** The limiter is off in tests; these cases ask for it, over an empty store. */
async function withRateLimits(run: () => Promise<void>): Promise<void> {
    const before = process.env.RATE_LIMIT_ENABLED;
    process.env.RATE_LIMIT_ENABLED = '1';
    clearAllRateLimits();
    try {
        await run();
    } finally {
        clearAllRateLimits();
        if (before === undefined) delete process.env.RATE_LIMIT_ENABLED;
        else process.env.RATE_LIMIT_ENABLED = before;
    }
}

describe('the HTTP+JSON binding (#6124): host consumers only, through the same core', () => {
    const rest = async (method: 'GET' | 'POST' | 'DELETE', restPath: string, opts: { token?: string | null; version?: string; body?: string; address?: string } = {}) => {
        const { NextRequest } = await import('next/server');
        const route = await import('@/app/api/a2a/[tenantSlug]/rest/[...path]/route');
        const url = new URL(`https://app.inflect.test/api/a2a/${T1}/rest/${restPath}`);
        const headers: Record<string, string> = { 'x-request-id': `req-rest-${crypto.randomUUID()}` };
        const token = opts.token === undefined ? tokenFor(T1) : opts.token;
        if (token) headers.authorization = `Bearer ${token}`;
        if (opts.version) headers['a2a-version'] = opts.version;
        if (opts.address) headers['x-real-ip'] = opts.address;
        const req = new NextRequest(url, { method, headers, ...(opts.body !== undefined ? { body: opts.body } : {}) });
        const ctx = { params: Promise.resolve({ tenantSlug: T1, path: url.pathname.split('/rest/')[1].split('/') }) };
        return route[method](req, ctx);
    };
    const hostRun = () =>
        prisma.workflowRun.create({
            data: {
                tenantId: T1,
                workflowKey: 'sap-transaction-review',
                status: 'COMPLETED',
                inboundHostConsumerId: world[T1].consumerId,
                inboundHostMessageId: `hc-msg-rest-${crypto.randomUUID()}`,
            },
        });

    beforeAll(async () => {
        await prisma.tenantSecuritySettings.updateMany({
            where: { tenantId: T1 },
            data: { agentMonthlyTokenBudget: 100_000, agentMaxConcurrentRuns: 5 },
        });
    });

    it('GET /tasks/{id} answers v1.0\'s Task alone, and polling it twice is not a replay', async () => {
        const run = await hostRun();
        const first = await rest('GET', `tasks/${run.id}`);
        const second = await rest('GET', `tasks/${run.id}`);
        expect([first.status, second.status, first.headers.get('content-type')]).toEqual([200, 200, 'application/a2a+json']);
        const task = await first.json();
        expect({ id: task.id, kind: task.kind, jsonrpc: task.jsonrpc, state: task.status.state, role: task.status.message.role }).toEqual({
            id: run.id,
            kind: undefined,
            jsonrpc: undefined,
            state: 'TASK_STATE_COMPLETED',
            role: 'ROLE_AGENT',
        });
    });

    it('subscribe streams StreamResponse events with no JSON-RPC envelope', async () => {
        const run = await hostRun();
        const res = await rest('POST', `tasks/${run.id}:subscribe`, { body: '' });
        expect([res.status, res.headers.get('content-type')]).toEqual([200, 'text/event-stream']);
        const events = (await res.text()).split('\n\n').filter((e) => e.startsWith('data: '));
        expect(events).toHaveLength(1);
        const event = JSON.parse(events[0].slice('data: '.length));
        expect({ keys: Object.keys(event), id: event.task.id }).toEqual({ keys: ['task'], id: run.id });
    });

    it('refuses a peer\'s credential before the peer path reads anything, and records why', async () => {
        const peerMessagesBefore = await prisma.peerAgentMessage.count({ where: { tenantId: T1 } });
        const res = await rest('POST', 'message:send', { token: 'iflp_not-a-host-token', body: '{}' });
        expect(res.status).toBe(401);
        expect((await res.json()).error).toEqual({ code: 401, status: 'UNAUTHENTICATED', message: 'Refused.' });
        const row = await prisma.auditLog.findFirst({
            where: { tenantId: T1, action: 'AUTHZ_DENIED', detailsJson: { path: ['reason'], equals: 'BINDING_ADMITS_HOST_CONSUMERS_ONLY' } },
        });
        expect(row).not.toBeNull();
        expect(await prisma.peerAgentMessage.count({ where: { tenantId: T1 } })).toBe(peerMessagesBefore);
        expect((await rest('GET', 'tasks/any', { token: null })).status).toBe(401);
    });

    it('answers the spec\'s own errors, with ErrorInfo, for what a host consumer may not do', async () => {
        const other = await prisma.workflowRun.create({
            data: { tenantId: T1, workflowKey: 'sap-transaction-review', status: 'COMPLETED' },
        });
        const cases = await Promise.all(
            (
                [
                    ['GET', 'tasks', undefined],
                    ['POST', `tasks/${other.id}:cancel`, undefined],
                    ['GET', `tasks/${other.id}/pushNotificationConfigs`, undefined],
                    ['GET', 'extendedAgentCard', undefined],
                    ['GET', `tasks/${other.id}`, undefined],
                    ['GET', `tasks/${other.id}`, '0.3'],
                ] as const
            ).map(async ([method, p, version]) => {
                const res = await rest(method, p, { version, ...(method === 'POST' ? { body: '{}' } : {}) });
                const body = await res.json();
                return [res.status, body.error.details?.[0]?.reason];
            }),
        );
        expect(cases).toEqual([
            [400, 'UNSUPPORTED_OPERATION'],
            [400, 'UNSUPPORTED_OPERATION'],
            [400, 'PUSH_NOTIFICATION_NOT_SUPPORTED'],
            [400, 'UNSUPPORTED_OPERATION'],
            [404, 'TASK_NOT_FOUND'],
            [400, 'VERSION_NOT_SUPPORTED'],
        ]);
    });

    it('a GET over its address\'s budget is 429, and records nothing further', async () => {
        const denied = () => prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED' } });
        await withRateLimits(async () => {
            const address = '198.51.100.21';
            for (let i = 0; i < API_READ_LIMIT.maxAttempts; i++) {
                await rest('GET', 'nothing/here', { address });
            }
            const before = await denied();
            const res = await rest('GET', 'tasks/any', { token: null, address });
            expect([res.status, (await res.json()).error.status]).toEqual([429, 'RESOURCE_EXHAUSTED']);
            expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
            expect(await denied()).toBe(before);
            // Another address keeps its own budget.
            expect((await rest('GET', 'tasks/any', { token: null, address: '198.51.100.22' })).status).toBe(401);
        });
    });

    it('a path that names no operation is 404 and reaches no core', async () => {
        const before = await prisma.hostConsumerMessage.count({ where: { tenantId: T1 } });
        const res = await rest('GET', 'nothing/here');
        expect([res.status, (await res.json()).error.status]).toEqual([404, 'NOT_FOUND']);
        expect(await prisma.hostConsumerMessage.count({ where: { tenantId: T1 } })).toBe(before);
    });
});

describe('the gRPC binding (#6124): a real listener, a real client, the same core', () => {
    // Loaded inside the describe so the rest of the file never loads grpc-js.
    const grpc = require('@grpc/grpc-js') as typeof import('@grpc/grpc-js');
    const { createA2aGrpcServer, bindA2aGrpcServer } = require('@/lib/agentic/a2a/grpc-server') as typeof import('@/lib/agentic/a2a/grpc-server');
    const { a2aGrpcMethods, decodeGrpcStatusDetails } = require('@/lib/agentic/a2a/grpc-codec') as typeof import('@/lib/agentic/a2a/grpc-codec');

    let server: import('@grpc/grpc-js').Server;
    let client: import('@grpc/grpc-js').Client;
    const method = (name: string) => {
        const found = a2aGrpcMethods().find((m) => m.name === name);
        if (!found) throw new Error(`no ${name}`);
        return found;
    };
    const identity = (b: Buffer) => b;

    type CallOpts = { token?: string | null; version?: string; headers?: Record<string, string> };
    const metadataFor = (opts: CallOpts) => {
        const md = new grpc.Metadata();
        for (const [name, value] of Object.entries(opts.headers ?? {})) md.set(name, value);
        const token = opts.token === undefined ? tokenFor(T1) : opts.token;
        if (token) md.set('authorization', `Bearer ${token}`);
        if (opts.version) md.set('a2a-version', opts.version);
        return md;
    };

    type Outcome = { ok: true; value: unknown } | { ok: false; code: number; details: unknown };
    const errorOf = (err: import('@grpc/grpc-js').ServiceError): Outcome => {
        const bin = err.metadata?.get('grpc-status-details-bin')[0];
        return { ok: false, code: err.code, details: bin instanceof Buffer ? decodeGrpcStatusDetails(bin) : null };
    };

    const unary = (name: string, request: unknown, opts: CallOpts & { raw?: Buffer } = {}) =>
        new Promise<Outcome>((resolve) => {
            const m = method(name);
            client.makeUnaryRequest(m.path, identity, identity, opts.raw ?? m.encodeRequest(request), metadataFor(opts), (err, value) => {
                if (err) return resolve(errorOf(err));
                resolve({ ok: true, value: m.decodeResponse(value!) });
            });
        });

    const stream = (name: string, request: unknown, opts: CallOpts = {}) =>
        new Promise<{ events: unknown[]; end: Outcome }>((resolve) => {
            const m = method(name);
            const events: unknown[] = [];
            const call = client.makeServerStreamRequest(m.path, identity, identity, m.encodeRequest(request), metadataFor(opts));
            call.on('data', (b: Buffer) => events.push(m.decodeResponse(b)));
            call.on('error', (err: import('@grpc/grpc-js').ServiceError) => resolve({ events, end: errorOf(err) }));
            call.on('end', () => resolve({ events, end: { ok: true, value: null } }));
        });

    const hostRun = () =>
        prisma.workflowRun.create({
            data: {
                tenantId: T1,
                workflowKey: 'sap-transaction-review',
                status: 'COMPLETED',
                inboundHostConsumerId: world[T1].consumerId,
                inboundHostMessageId: `hc-msg-grpc-${crypto.randomUUID()}`,
            },
        });
    const reasonOf = (o: Outcome) =>
        o.ok ? 'OK' : [o.code, ((o.details as { details?: Array<{ reason?: string }> } | null)?.details ?? [])[0]?.reason ?? null];

    beforeAll(async () => {
        server = createA2aGrpcServer();
        const port = await bindA2aGrpcServer(server, 0);
        client = new grpc.Client(`127.0.0.1:${port}`, grpc.credentials.createInsecure());
    });
    afterAll(async () => {
        client?.close();
        await new Promise<void>((resolve) => (server ? server.tryShutdown(() => resolve()) : resolve()));
    });

    it('GetTask answers v1.0\'s Task, decoded by the client from protobuf', async () => {
        const run = await hostRun();
        const res = await unary('GetTask', { tenant: T1, id: run.id });
        expect(res.ok).toBe(true);
        const task = (res as { value: { id: string; status: { state: string; message: { role: string } } } }).value;
        expect({ id: task.id, state: task.status.state, role: task.status.message.role }).toEqual({
            id: run.id,
            state: 'TASK_STATE_COMPLETED',
            role: 'ROLE_AGENT',
        });
    });

    it('SubscribeToTask streams StreamResponse messages and ends OK', async () => {
        const run = await hostRun();
        const { events, end } = await stream('SubscribeToTask', { tenant: T1, id: run.id });
        expect(end).toEqual({ ok: true, value: null });
        expect(events).toHaveLength(1);
        expect((events[0] as { task: { id: string } }).task.id).toBe(run.id);
    });

    it('refuses a peer\'s credential UNAUTHENTICATED, with no reason sent, and records why', async () => {
        const before = await prisma.auditLog.count({
            where: { tenantId: T1, action: 'AUTHZ_DENIED', detailsJson: { path: ['reason'], equals: 'BINDING_ADMITS_HOST_CONSUMERS_ONLY' } },
        });
        const res = await unary('GetTask', { tenant: T1, id: 'any' }, { token: 'iflp_not-a-host-token' });
        expect(reasonOf(res)).toEqual([grpc.status.UNAUTHENTICATED, null]);
        const after = await prisma.auditLog.count({
            where: { tenantId: T1, action: 'AUTHZ_DENIED', detailsJson: { path: ['reason'], equals: 'BINDING_ADMITS_HOST_CONSUMERS_ONLY' } },
        });
        expect(after).toBe(before + 1);
        expect(reasonOf(await unary('GetTask', { tenant: T1, id: 'any' }, { token: null }))[0]).toBe(grpc.status.UNAUTHENTICATED);
    });

    it('answers the spec\'s own errors with ErrorInfo in grpc-status-details-bin', async () => {
        const other = await prisma.workflowRun.create({
            data: { tenantId: T1, workflowKey: 'sap-transaction-review', status: 'COMPLETED' },
        });
        const cases = [
            reasonOf(await unary('ListTasks', { tenant: T1 })),
            reasonOf(await unary('CancelTask', { tenant: T1, id: other.id })),
            reasonOf(await unary('GetExtendedAgentCard', { tenant: T1 })),
            reasonOf(await unary('GetTask', { tenant: T1, id: other.id })),
            reasonOf(await unary('GetTask', { tenant: T1, id: other.id }, { version: '0.3' })),
        ];
        expect(cases).toEqual([
            [grpc.status.FAILED_PRECONDITION, 'UNSUPPORTED_OPERATION'],
            [grpc.status.FAILED_PRECONDITION, 'UNSUPPORTED_OPERATION'],
            [grpc.status.FAILED_PRECONDITION, 'UNSUPPORTED_OPERATION'],
            [grpc.status.NOT_FOUND, 'TASK_NOT_FOUND'],
            [grpc.status.FAILED_PRECONDITION, 'VERSION_NOT_SUPPORTED'],
        ]);
    });

    it('SendMessage reaches the core as v1.0 JSON-RPC: a push configuration is refused as at the JSON-RPC door', async () => {
        const before = await prisma.hostConsumerMessage.count({ where: { tenantId: T1 } });
        const refusals = () =>
            prisma.auditLog.count({
                where: { tenantId: T1, action: 'AUTHZ_DENIED', detailsJson: { path: ['reason'], equals: 'PUSH_NOTIFICATION_REFUSED' } },
            });
        const refusedBefore = await refusals();
        const res = await unary('SendMessage', {
            tenant: T1,
            message: {
                messageId: 'm-grpc-push',
                role: 'ROLE_USER',
                parts: [{ text: 'review' }],
                metadata: { workflowKey: 'sap-transaction-review' },
            },
            configuration: { taskPushNotificationConfig: { url: 'https://host.example/push' } },
        });
        expect(reasonOf(res)).toEqual([grpc.status.PERMISSION_DENIED, null]);
        expect(await refusals()).toBe(refusedBefore + 1);
        expect(await prisma.hostConsumerMessage.count({ where: { tenantId: T1 } })).toBe(before);
    });

    it('a call with no tenant, or bytes that do not decode, is INVALID_ARGUMENT and reaches no core', async () => {
        const before = await prisma.hostConsumerMessage.count({ where: { tenantId: T1 } });
        expect(reasonOf(await unary('SendMessage', { message: { messageId: 'm', role: 'ROLE_USER', parts: [{ text: 'x' }] } }))).toEqual([
            grpc.status.INVALID_ARGUMENT,
            null,
        ]);
        expect(reasonOf(await unary('SendMessage', null, { raw: Buffer.from([0xff, 0xff, 0xff]) }))).toEqual([grpc.status.INVALID_ARGUMENT, null]);
        expect(await prisma.hostConsumerMessage.count({ where: { tenantId: T1 } })).toBe(before);
    });

    it('an address over its budget is RESOURCE_EXHAUSTED, and nothing further is recorded', async () => {
        const denied = () => prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED' } });
        const anonymous = (headers: Record<string, string>) => unary('GetTask', { tenant: T1, id: 'any' }, { token: null, headers });
        await withRateLimits(async () => {
            const before = await denied();
            for (let i = 0; i < API_MUTATION_LIMIT.maxAttempts; i++) {
                expect(reasonOf(await anonymous({ 'x-real-ip': '198.51.100.31' }))[0]).toBe(grpc.status.UNAUTHENTICATED);
            }
            const atLimit = await denied();
            expect(atLimit).toBe(before + API_MUTATION_LIMIT.maxAttempts);

            // A header the caller itself can add to buys no second budget.
            const over = await anonymous({ 'x-real-ip': '198.51.100.31', 'x-forwarded-for': '203.0.113.200' });
            expect(reasonOf(over)).toEqual([grpc.status.RESOURCE_EXHAUSTED, null]);
            // A stream is a call like any other.
            const streamed = await stream('SubscribeToTask', { tenant: T1, id: 'any' }, { token: null, headers: { 'x-real-ip': '198.51.100.31' } });
            expect(reasonOf(streamed.end)[0]).toBe(grpc.status.RESOURCE_EXHAUSTED);
            expect(await denied()).toBe(atLimit);

            // Another address keeps its own budget.
            expect(reasonOf(await anonymous({ 'x-real-ip': '198.51.100.32' }))[0]).toBe(grpc.status.UNAUTHENTICATED);
        });
    });

    it('a call that names no proxy address is counted against its own socket', async () => {
        await withRateLimits(async () => {
            const codes: unknown[] = [];
            // `x-real-ip` that is not an address is not a key to be varied.
            for (let i = 0; i <= API_MUTATION_LIMIT.maxAttempts; i++) {
                const res = await unary('GetTask', { id: 'any' }, { token: null, headers: { 'x-real-ip': `not-an-address-${i}` } });
                codes.push(reasonOf(res)[0]);
            }
            expect(codes.slice(0, -1).every((c) => c === grpc.status.INVALID_ARGUMENT)).toBe(true);
            expect(codes.at(-1)).toBe(grpc.status.RESOURCE_EXHAUSTED);
        });
    });

    it('records a request id only when it has the shape of one', async () => {
        const refusedWith = async (requestId: string) => {
            await unary('GetTask', { tenant: T1, id: 'any' }, { token: null, headers: { 'x-request-id': requestId } });
            const row = await prisma.auditLog.findFirst({
                where: { tenantId: T1, action: 'AUTHZ_DENIED' },
                orderBy: { createdAt: 'desc' },
                select: { requestId: true },
            });
            return row?.requestId;
        };
        const good = `req-${crypto.randomUUID()}`;
        expect(await refusedWith(good)).toBe(good);
        expect(await refusedWith('x'.repeat(4000))).toMatch(/^[0-9a-f-]{36}$/);
        expect(await refusedWith('free text, with spaces')).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('a token for one workspace does not reach another by naming it', async () => {
        const run = await prisma.workflowRun.create({
            data: {
                tenantId: T2,
                workflowKey: 'sap-transaction-review',
                status: 'COMPLETED',
                inboundHostConsumerId: world[T2].consumerId,
                inboundHostMessageId: `hc-msg-grpc-${crypto.randomUUID()}`,
            },
        });
        const res = await unary('GetTask', { tenant: T2, id: run.id });
        expect(res.ok).toBe(false);
    });
});
