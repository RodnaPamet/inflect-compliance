/**
 * A2A PEER INVITATIONS through the real usecases and the real database (#3752;
 * owner decisions 2026-11-11). Two workspaces, A and B, on one deployment.
 *
 *   1. THE FLOW. A invites; B reads A's card and accepts in one act, which
 *      pins A, exchanges tokens with A and stores B's outbound connection; A
 *      holds B registered UNPINNED with its own outbound connection, and one
 *      approval by a person in A admits B. Both connections start DISABLED.
 *   2. SINGLE USE. A code works once; an expired or revoked one does not; a
 *      failed acceptance leaves nothing issued on the accepting side.
 *   3. THE ACCEPTANCE ITSELF. Signed by the key the acceptor's own card names,
 *      fresh, and acted on as the inviting person as they stand now.
 *   4. WHO MAY. A person with the register key and the admin tier; never an
 *      API key; a workflow that needs inputs is never offered.
 *   5. ISOLATION. Under `app_user` a workspace sees only its own invitations,
 *      and cannot delete one.
 *
 * The network is the seam: both cards are served by the real card usecase,
 * and B's acceptance POST is handed straight to A's machine handler.
 */
let mockA2aOrigin: string | null = 'https://inflect.test';
jest.mock('@/lib/agentic/a2a/origin', () => ({ inflectA2aOrigin: () => mockA2aOrigin }));

import { MembershipStatus, PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { registerWorkflow } from '@/lib/agentic/workflow-registry';
import { inflectA2aIdentity } from '@/lib/agentic/a2a/own-card';
import {
    PEER_INVITATION_ACCEPT_VERSION,
    hashPeerInvitationCode,
    mintPeerInvitationCode,
    peerInvitationAcceptVersionFor,
    signPeerInvitationAcceptance,
} from '@/lib/agentic/a2a/invitation';
import { getTenantA2aAgentCard } from '@/app-layer/usecases/a2a-agent-card';
import { resolveTenantA2aSigningKey, rotateTenantA2aSigningKey } from '@/app-layer/usecases/a2a-signing-key';
import { approvePeerAgentCard, checkPeerAdmission, listPeerOutboundConnections, readPeerAgentCard } from '@/app-layer/usecases/peer-agents';
import { revokePeerInboundCredential } from '@/app-layer/usecases/a2a-peer-credentials';
import {
    acceptPeerInvitation,
    acceptPeerInvitationAtInviter,
    createPeerInvitation,
    listPeerInvitations,
    previewPeerInvitation,
    revokePeerInvitation,
} from '@/app-layer/usecases/peer-invitations';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const ORIGIN = 'https://inflect.test';
const A = 'peer-invite-a';
const B = 'peer-invite-b';
const C = 'peer-invite-c';
/** Holds no A2A signing key: it can neither invite nor accept. */
const D = 'peer-invite-d';
/** Accepts only in the failure tests, so no other test's connection stands in its way. */
const E = 'peer-invite-e';
const TENANTS = [A, B, C, D, E];
const NEEDS_INPUT_WF = 'peer-invite-needs-input';

interface World {
    ownerUserId: string;
    vendorId: string;
    agentId: string;
}
const world: Record<string, World> = {};

const ownerCtx = (t: string, extra: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext('OWNER', { tenantId: t, tenantSlug: t, userId: world[t].ownerUserId, ...extra });

/** Serve every tenant's real, signed card at its identity; anything else is a 404. */
const fetchImpl = jest.fn(async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    for (const t of TENANTS) {
        if (url === inflectA2aIdentity(ORIGIN, t)) {
            const card = await getTenantA2aAgentCard({ tenantSlug: t, requestId: 'test' });
            return card ? new Response(JSON.stringify(card), { status: 200 }) : new Response('', { status: 404 });
        }
    }
    return new Response('', { status: 404 });
}) as unknown as typeof fetch;

/** B's acceptance POST, handed to the inviting tenant's own machine handler. */
let lastInviterOutcome: Awaited<ReturnType<typeof acceptPeerInvitationAtInviter>> | null = null;
const postImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const m = /^\/api\/a2a\/([^/]+)\/invitations$/.exec(url.pathname);
    if (url.origin !== ORIGIN || !m) return new Response('', { status: 404 });
    const headers = new Headers(init?.headers);
    lastInviterOutcome = await acceptPeerInvitationAtInviter(
        {
            tenantSlug: m[1],
            body: String(init?.body ?? ''),
            signature: headers.get('x-inflect-invitation-signature'),
            requestId: 'test-accept',
        },
        { fetchImpl },
    );
    return lastInviterOutcome.ok
        ? new Response(lastInviterOutcome.answer, { status: 200 })
        : new Response(JSON.stringify({ error: 'refused' }), { status: lastInviterOutcome.status });
}) as unknown as typeof fetch;

const seam = { fetchImpl, postImpl };

async function clearAll(): Promise<void> {
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        const tables = await tx.$queryRawUnsafe<{ table_name: string }[]>(
            `SELECT table_name FROM information_schema.columns
              WHERE table_schema = 'public' AND column_name = 'tenantId'`,
        );
        for (const { table_name } of tables) {
            await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
        }
        await tx.$executeRawUnsafe(`DELETE FROM "Tenant" WHERE "id" = ANY($1::text[])`, TENANTS);
    });
    await prisma.user.deleteMany({ where: { emailHash: { in: TENANTS.map((t) => hashForLookup(`owner@${t}.test`)) } } });
}

async function seed(t: string): Promise<void> {
    await prisma.tenant.create({ data: { id: t, name: t, slug: t } });
    const email = `owner@${t}.test`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
    await prisma.tenantMembership.create({ data: { tenantId: t, userId: user.id, role: Role.OWNER, status: MembershipStatus.ACTIVE } });
    const vendor = await prisma.vendor.create({ data: { tenantId: t, name: `Partner of ${t}` } });
    const sys = await prisma.aiSystem.create({ data: { tenantId: t, name: `A2A host ${t}`, ownerUserId: user.id } });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId: t,
            aiSystemId: sys.id,
            name: `A2A receiver ${t}`,
            autonomyLevel: 2,
            dataAccessScope: 'EXTERNAL_EGRESS',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: user.id,
            status: 'ACTIVE',
            riskTier: 'LOW',
            riskTierScoredAt: new Date(),
        },
    });
    world[t] = { ownerUserId: user.id, vendorId: vendor.id, agentId: agent.id };
    if (t !== D) await rotateTenantA2aSigningKey(ownerCtx(t));
}

const grant = (t: string) => ({
    ownerUserId: world[t].ownerUserId,
    vendorId: world[t].vendorId,
    riskTier: 'MODERATE' as const,
    receivingAgentId: world[t].agentId,
    workflowKeys: ['diagnostic'],
});

async function invite(from: string): Promise<string> {
    return (await createPeerInvitation(ownerCtx(from), grant(from))).code;
}

async function accept(by: string, code: string) {
    const preview = await previewPeerInvitation(ownerCtx(by), { invitation: code }, seam);
    return acceptPeerInvitation(
        ownerCtx(by),
        { invitation: code, reviewedCardHash: preview.cardHash, name: `Peer from ${by}`, ...grant(by) },
        seam,
    );
}

async function asTenant<T>(tenantId: string | null, fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        if (tenantId) await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', '${tenantId}', true)`);
        return fn(tx as unknown as PrismaClient);
    });
}

beforeAll(async () => {
    registerWorkflow({
        key: NEEDS_INPUT_WF,
        name: 'Needs an input a peer cannot send',
        description: 'invitation test',
        requiredInput: ['riskId'],
        steps: [{ kind: 'READ', label: 'posture', tool: 'get_compliance_posture' }],
    });
    await clearAll();
    for (const t of TENANTS) await seed(t);
});

afterAll(async () => {
    await clearAll();
    await prisma.$disconnect();
});

describe('1. invite in A, accept in B, approve in A', () => {
    it('connects both workspaces with three acts, and nothing flows to A until a person in A approves', async () => {
        const code = await invite(A);
        expect(code.startsWith(`${inflectA2aIdentity(ORIGIN, A)}#iflinv_`)).toBe(true);
        // Stored as a hash only.
        const stored = await prisma.peerInvitation.findFirstOrThrow({ where: { tenantId: A } });
        expect(stored.status).toBe('PENDING');
        expect(stored.codeHash).toBe(hashPeerInvitationCode(code.split('#')[1]));
        expect(JSON.stringify(stored)).not.toContain(code.split('#')[1]);

        // B reads A's card, then accepts.
        const preview = await previewPeerInvitation(ownerCtx(B), { invitation: code }, seam);
        expect(preview.cardUrl).toBe(inflectA2aIdentity(ORIGIN, A));
        const aKey = await resolveTenantA2aSigningKey(ownerCtx(A));
        expect(preview.keyFingerprint).toBe(aKey!.fingerprint);
        expect(await prisma.peerAgent.count({ where: { tenantId: B } })).toBe(0);

        const accepted = await acceptPeerInvitation(
            ownerCtx(B),
            { invitation: code, reviewedCardHash: preview.cardHash, name: 'Workspace A', ...grant(B) },
            seam,
        );

        // In B: A is registered with its card's key and PINNED, B issued A a
        // token, and B's outbound connection to A holds the token A issued.
        const aInB = await prisma.peerAgent.findUniqueOrThrow({ where: { id: accepted.peerId } });
        expect(aInB.cardUrl).toBe(inflectA2aIdentity(ORIGIN, A));
        expect(aInB.signingKeyFingerprint).toBe(aKey!.fingerprint);
        expect(aInB.pinnedCardHash).toBe(preview.cardHash);
        expect(await prisma.peerAgentInboundCredential.count({ where: { tenantId: B, peerId: aInB.id, revokedAt: null } })).toBe(1);
        const bConn = await prisma.integrationConnection.findUniqueOrThrow({ where: { id: accepted.connectionId } });
        expect(bConn.provider).toBe('a2a-peer');
        expect(bConn.configJson).toEqual({ peerId: aInB.id });
        // The peer's page reads the connection that sends to it, and its rung (#3752).
        expect(await listPeerOutboundConnections(ownerCtx(B), aInB.id)).toEqual([
            { id: bConn.id, name: bConn.name, isEnabled: true, mode: 'DISABLED' },
        ]);
        await expect(listPeerOutboundConnections(makeRequestContext('READER', { tenantId: B, tenantSlug: B, userId: world[B].ownerUserId }), aInB.id)).rejects.toThrow();
        // No stored rung reads as DISABLED (`coerceStoredMode`): sending stays off.
        expect(bConn.externalWriteMode).toBeNull();

        // In A: the invitation is ACCEPTED and names B; B is registered
        // UNPINNED with the invitation's owner, supplier, tier and grant.
        const used = await prisma.peerInvitation.findUniqueOrThrow({ where: { id: stored.id } });
        expect(used.status).toBe('ACCEPTED');
        expect(used.acceptedCardUrl).toBe(inflectA2aIdentity(ORIGIN, B));
        const bInA = await prisma.peerAgent.findUniqueOrThrow({ where: { id: used.acceptedPeerId! } });
        expect(bInA.tenantId).toBe(A);
        expect(bInA.pinnedCardHash).toBeNull();
        expect(bInA.ownerUserId).toBe(world[A].ownerUserId);
        expect(bInA.vendorId).toBe(world[A].vendorId);
        expect(bInA.riskTier).toBe('MODERATE');
        const aCred = await prisma.peerAgentInboundCredential.findFirstOrThrow({
            where: { tenantId: A, peerId: bInA.id, revokedAt: null },
        });
        expect(aCred.receivingAgentId).toBe(world[A].agentId);
        expect(aCred.workflowKeys).toEqual(['diagnostic']);
        const aConns = await prisma.integrationConnection.findMany({ where: { tenantId: A, provider: 'a2a-peer' } });
        expect(aConns).toHaveLength(1);
        expect(aConns[0].configJson).toEqual({ peerId: bInA.id });
        expect(aConns[0].externalWriteMode).toBeNull();
        // The address once, not twice: the peer's name already carries it.
        expect(aConns[0].name).toBe(`A2A → Inflect (inflect.test/${B})`);
        expect(bInA.name).toBe(`Inflect (inflect.test/${B})`);
        // The owner is told.
        expect(
            await prisma.notification.count({ where: { tenantId: A, userId: world[A].ownerUserId, linkUrl: `/t/${A}/agents/peers/${bInA.id}` } }),
        ).toBe(1);

        // B admits A now; A does not admit B until a person in A approves B's card.
        expect((await checkPeerAdmission(ownerCtx(B), aInB.id, seam)).admitted).toBe(true);
        expect((await checkPeerAdmission(ownerCtx(A), bInA.id, seam)).admitted).toBe(false);
        const read = await readPeerAgentCard(ownerCtx(A), bInA.id, seam);
        if (!read.live.readable) throw new Error('card unreadable');
        await approvePeerAgentCard(ownerCtx(A), bInA.id, { expectedCardHash: read.live.hashes.cardHash }, seam);
        expect((await checkPeerAdmission(ownerCtx(A), bInA.id, seam)).admitted).toBe(true);
    });
});

describe('2. single use', () => {
    it('a used code is refused, and the refused attempt leaves no token issued in the accepting workspace', async () => {
        const code = await invite(A);
        await accept(C, code);
        const cPeer = await prisma.peerAgent.findFirstOrThrow({ where: { tenantId: C, cardUrl: inflectA2aIdentity(ORIGIN, A) } });
        // Already connected: refused before anything is written or sent, so a
        // working token is never put at risk by a second acceptance.
        lastInviterOutcome = null;
        await expect(accept(C, code)).rejects.toMatchObject({ details: { reason: 'ALREADY_CONNECTED' } });
        expect(lastInviterOutcome).toBeNull();
        expect(await prisma.peerAgentInboundCredential.count({ where: { tenantId: C, peerId: cPeer.id, revokedAt: null } })).toBe(1);

        // Disconnected, the same code is refused by A, and the token C issued
        // for the attempt is taken back.
        await revokePeerInboundCredential(ownerCtx(C), cPeer.id);
        await expect(accept(C, code)).rejects.toMatchObject({ details: { reason: 'INVITER_REFUSED' } });
        expect(lastInviterOutcome).toMatchObject({ ok: false, reason: 'INVITATION_NOT_PENDING' });
        expect(await prisma.peerAgentInboundCredential.count({ where: { tenantId: C, peerId: cPeer.id, revokedAt: null } })).toBe(0);
    });

    it('an expired invitation is refused', async () => {
        const minted = mintPeerInvitationCode();
        await prisma.peerInvitation.create({
            data: {
                tenantId: A,
                codeHash: minted.codeHash,
                codePrefix: minted.codePrefix,
                ...grant(A),
                expiresAt: new Date(Date.now() - 1000),
                createdByUserId: world[A].ownerUserId,
            },
        });
        await expect(accept(C, `${inflectA2aIdentity(ORIGIN, A)}#${minted.code}`)).rejects.toMatchObject({
            details: { reason: 'INVITER_REFUSED' },
        });
        expect(lastInviterOutcome).toMatchObject({ ok: false, reason: 'INVITATION_NOT_PENDING' });
    });

    it('a revoked invitation is refused, and a revoked invitation does not change again', async () => {
        const created = await createPeerInvitation(ownerCtx(A), grant(A));
        await revokePeerInvitation(ownerCtx(A), created.invitation.id);
        await expect(accept(C, created.code)).rejects.toMatchObject({ details: { reason: 'INVITER_REFUSED' } });
        await expect(
            prisma.peerInvitation.update({ where: { id: created.invitation.id }, data: { status: 'PENDING', revokedAt: null, revokedByUserId: null } }),
        ).rejects.toThrow(/PEER_INVITATION_FINAL/);
        await expect(revokePeerInvitation(ownerCtx(A), created.invitation.id)).rejects.toThrow(/No pending invitation/);
    });

    it('what an invitation grants cannot be changed after it is created', async () => {
        const created = await createPeerInvitation(ownerCtx(A), grant(A));
        await expect(
            prisma.peerInvitation.update({ where: { id: created.invitation.id }, data: { workflowKeys: ['diagnostic', 'other'] } }),
        ).rejects.toThrow(/PEER_INVITATION_FROZEN/);
        await revokePeerInvitation(ownerCtx(A), created.invitation.id);
    });
});

describe('3. the acceptance', () => {
    async function signedBody(code: string, signer: string, overrides: Record<string, unknown> = {}) {
        const key = await resolveTenantA2aSigningKey(ownerCtx(signer));
        const body = JSON.stringify({
            // The version the signer's key signs (#6091): 2 once it holds a half.
            v: peerInvitationAcceptVersionFor(key!),
            code,
            cardUrl: inflectA2aIdentity(ORIGIN, signer),
            token: `iflp_${'x'.repeat(40)}`,
            issuedAt: new Date().toISOString(),
            ...overrides,
        });
        return { body, signature: signPeerInvitationAcceptance(body, key!) };
    }
    const atA = (body: string, signature: string | null) =>
        acceptPeerInvitationAtInviter({ tenantSlug: A, body, signature, requestId: 'test' }, { fetchImpl });

    it('is refused when signed by a key other than the one the named card carries', async () => {
        const code = (await invite(A)).split('#')[1];
        // Names C's card, signed by B's key.
        const { body } = await signedBody(code, C);
        const forged = await signedBody(code, B);
        expect(await atA(body, forged.signature)).toMatchObject({ ok: false, reason: 'SIGNATURE_INVALID' });
        expect(await atA(body, null)).toMatchObject({ ok: false, reason: 'SIGNATURE_INVALID' });
        expect((await prisma.peerInvitation.findFirstOrThrow({ where: { tenantId: A, codeHash: hashPeerInvitationCode(code) } })).status).toBe(
            'PENDING',
        );
    });

    it('is refused when it is stale, or names the inviting workspace itself', async () => {
        const code = (await invite(A)).split('#')[1];
        const stale = await signedBody(code, B, { issuedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString() });
        expect(await atA(stale.body, stale.signature)).toMatchObject({ ok: false, reason: 'ACCEPTANCE_STALE' });
        const self = await signedBody(code, A);
        expect(await atA(self.body, self.signature)).toMatchObject({ ok: false, reason: 'INVITATION_TO_SELF' });
    });

    it('acts as the inviting person as they stand now: one who has since left refuses it', async () => {
        // A second owner invites, then is deactivated before the acceptance arrives.
        const email = `second-owner@${A}.test`;
        const second = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: second.id, role: Role.OWNER, status: MembershipStatus.ACTIVE } });
        try {
            const created = await createPeerInvitation(ownerCtx(A, { userId: second.id }), grant(A));
            await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: second.id }, data: { status: 'DEACTIVATED' } });
            const { body, signature } = await signedBody(created.code.split('#')[1], B);
            expect(await atA(body, signature)).toMatchObject({ ok: false, reason: 'INVITER_NOT_AUTHORISED' });
        } finally {
            await prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(`DELETE FROM "PeerInvitation" WHERE "createdByUserId" = $1`, second.id);
                await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "userId" = $1`, second.id);
            });
            await deleteAuditRowsForTenants(prisma, [A]);
            await prisma.user.delete({ where: { id: second.id } });
        }
    });

    it('the accepting side refuses a moved card, and connects nothing', async () => {
        const code = await invite(A);
        const before = await prisma.peerAgentInboundCredential.count({ where: { tenantId: C } });
        await expect(
            acceptPeerInvitation(ownerCtx(C), { invitation: code, reviewedCardHash: 'f'.repeat(64), name: 'A', ...grant(C) }, seam),
        ).rejects.toThrow(/differs from the one reviewed/);
        expect(await prisma.peerAgentInboundCredential.count({ where: { tenantId: C } })).toBe(before);
    });
});

describe('4. who may', () => {
    it('refuses a reader, an API key, and a workflow that needs inputs', async () => {
        const reader = makeRequestContext('READER', { tenantId: A, tenantSlug: A, userId: world[A].ownerUserId });
        await expect(createPeerInvitation(reader, grant(A))).rejects.toThrow(/admin.agent_registry/);
        await expect(createPeerInvitation(ownerCtx(A, { apiKeyId: 'key_1' }), grant(A))).rejects.toThrow(/not by an API key/);
        await expect(createPeerInvitation(ownerCtx(A), { ...grant(A), workflowKeys: [NEEDS_INPUT_WF] })).rejects.toMatchObject({
            details: { reason: 'WORKFLOW_NEEDS_INPUT' },
        });
        await expect(previewPeerInvitation(ownerCtx(B), { invitation: 'not a code' }, seam)).rejects.toMatchObject({
            details: { reason: 'INVITATION_MALFORMED' },
        });
    });
});

describe('5. isolation', () => {
    it('a workspace lists only its own invitations, and app_user can neither read across nor delete', async () => {
        expect((await listPeerInvitations(ownerCtx(B))).every((i) => i.receivingAgentId === world[B].agentId)).toBe(true);
        const aIds = (await listPeerInvitations(ownerCtx(A))).map((i) => i.id);
        expect(aIds.length).toBeGreaterThan(0);
        const seenByB = await asTenant(B, (tx) => tx.peerInvitation.findMany({ select: { id: true } }));
        expect(seenByB.map((r) => r.id).filter((id) => aIds.includes(id))).toEqual([]);
        await expect(asTenant(null, (tx) => tx.peerInvitation.count())).resolves.toBe(0);
        await expect(asTenant(A, (tx) => tx.peerInvitation.deleteMany({ where: { id: aIds[0] } }))).rejects.toThrow();
        await expect(revokePeerInvitation(ownerCtx(B), aIds[0])).rejects.toThrow(/No pending invitation/);
    });
});

describe('6. what is refused before anything is written', () => {
    /** Another implementation's card: A's real card with Inflect's signing block taken off. */
    const STRANGER = 'https://elsewhere.test/api/a2a/stranger/agent-card.json';
    const strangerFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url !== STRANGER) return fetchImpl(input, init);
        const card = (await getTenantA2aAgentCard({ tenantSlug: A, requestId: 'test' })) as unknown as Record<string, unknown>;
        const { ['x-inflect']: _signingBlock, ...stranger } = card;
        return new Response(JSON.stringify(stranger), { status: 200 });
    }) as unknown as typeof fetch;
    const codeAt = (cardUrl: string) => `${cardUrl}#${mintPeerInvitationCode().code}`;

    const acceptBy = (by: string, invitation: string, extra: Record<string, unknown> = {}, opts = seam) =>
        acceptPeerInvitation(ownerCtx(by), { invitation, reviewedCardHash: 'f'.repeat(64), name: 'A', ...grant(by), ...extra }, opts);

    afterEach(() => {
        mockA2aOrigin = ORIGIN;
    });

    it('an invitation naming an unknown workflow, an unusable agent or a supplier this workspace lacks', async () => {
        await expect(createPeerInvitation(ownerCtx(A), { ...grant(A), workflowKeys: ['no-such-workflow'] })).rejects.toMatchObject({
            details: { reason: 'WORKFLOW_UNKNOWN' },
        });
        await expect(createPeerInvitation(ownerCtx(A), { ...grant(A), receivingAgentId: world[B].agentId })).rejects.toMatchObject({
            details: { reason: 'AGENT_NOT_USABLE' },
        });
        await expect(createPeerInvitation(ownerCtx(A), { ...grant(A), vendorId: world[B].vendorId })).rejects.toThrow(
            /selected supplier does not exist/,
        );
    });

    it('a deployment with no public address, and a workspace with no signing key, neither invite nor accept', async () => {
        const code = await invite(A);

        await expect(createPeerInvitation(ownerCtx(D), grant(D))).rejects.toMatchObject({ details: { reason: 'NO_SIGNING_KEY' } });
        await expect(acceptBy(D, code)).rejects.toMatchObject({ details: { reason: 'NO_SIGNING_KEY' } });

        mockA2aOrigin = null;
        await expect(createPeerInvitation(ownerCtx(A), grant(A))).rejects.toMatchObject({ details: { reason: 'NO_PUBLIC_ORIGIN' } });
        await expect(acceptBy(B, code)).rejects.toMatchObject({ details: { reason: 'NO_PUBLIC_ORIGIN' } });
    });

    it('a workspace previewing or accepting its own invitation, a malformed code, or a blank name', async () => {
        const code = await invite(A);
        await expect(previewPeerInvitation(ownerCtx(A), { invitation: code }, seam)).rejects.toMatchObject({
            details: { reason: 'INVITATION_TO_SELF' },
        });
        await expect(acceptBy(A, code)).rejects.toMatchObject({ details: { reason: 'INVITATION_TO_SELF' } });
        await expect(acceptBy(E, 'not a code')).rejects.toMatchObject({ details: { reason: 'INVITATION_MALFORMED' } });
        await expect(acceptBy(E, code, { name: '   ' })).rejects.toThrow(/A peer needs a name/);
    });

    it("a card that cannot be read, or names no key it was signed with, is never previewed", async () => {
        await expect(previewPeerInvitation(ownerCtx(B), { invitation: codeAt(inflectA2aIdentity(ORIGIN, 'nobody')) }, seam)).rejects.toMatchObject({
            details: { reason: 'CARD_UNREADABLE' },
        });
        await expect(
            previewPeerInvitation(ownerCtx(B), { invitation: codeAt(STRANGER) }, { fetchImpl: strangerFetch }),
        ).rejects.toMatchObject({ details: { reason: 'CARD_NAMES_NO_KEY' } });
    });

    it('an inviter that cannot be reached, or answers with no token, leaves nothing issued in the accepting workspace', async () => {
        const unreachable = (async () => {
            throw new Error('connection refused');
        }) as unknown as typeof fetch;
        const answers: Array<[string, Response]> = [
            ['not JSON', new Response('not json', { status: 200 })],
            ['JSON without a token', new Response(JSON.stringify({ v: PEER_INVITATION_ACCEPT_VERSION }), { status: 200 })],
            ['an empty body', new Response(null, { status: 200 })],
            ['an answer past the cap', new Response(JSON.stringify({ token: 'x'.repeat(10_000) }), { status: 200 })],
        ];

        const first = await invite(A);
        const preview = await previewPeerInvitation(ownerCtx(E), { invitation: first }, seam);
        await expect(
            acceptPeerInvitation(
                ownerCtx(E),
                { invitation: first, reviewedCardHash: preview.cardHash, name: 'From A', ...grant(E) },
                { fetchImpl, postImpl: unreachable },
            ),
        ).rejects.toMatchObject({ details: { reason: 'INVITER_UNREACHABLE' } });
        expect(await prisma.peerAgentInboundCredential.count({ where: { tenantId: E, revokedAt: null } })).toBe(0);

        const outcomes: Array<[string, unknown, number]> = [];
        for (const [label, answer] of answers) {
            const code = await invite(A);
            const refusal = await acceptPeerInvitation(
                ownerCtx(E),
                { invitation: code, reviewedCardHash: preview.cardHash, name: 'From A', ...grant(E) },
                { fetchImpl, postImpl: (async () => answer) as unknown as typeof fetch },
            ).then(
                () => 'ACCEPTED',
                (err: { details?: { reason?: string } }) => err.details?.reason,
            );
            outcomes.push([label, refusal, await prisma.peerAgentInboundCredential.count({ where: { tenantId: E, revokedAt: null } })]);
        }
        expect(outcomes).toEqual(answers.map(([label]) => [label, 'INVITER_REFUSED', 0]));
    });

    it('listing or revoking invitations takes the register key, and a revocation is a person\'s', async () => {
        const reader = makeRequestContext('READER', { tenantId: A, tenantSlug: A, userId: world[A].ownerUserId });
        const created = await createPeerInvitation(ownerCtx(A), grant(A));

        await expect(listPeerInvitations(reader)).rejects.toThrow(/requires admin.agent_registry/);
        await expect(revokePeerInvitation(reader, created.invitation.id)).rejects.toThrow(/requires admin.agent_registry/);
        await expect(revokePeerInvitation(ownerCtx(A, { apiKeyId: 'key_1' }), created.invitation.id)).rejects.toThrow(
            /revoked by a person, not by an API key/,
        );
        expect((await prisma.peerInvitation.findUniqueOrThrow({ where: { id: created.invitation.id } })).status).toBe('PENDING');
    });

    describe('at the inviting side', () => {
        async function signed(code: string, signer: string, cardUrl: string) {
            const key = await resolveTenantA2aSigningKey(ownerCtx(signer));
            const body = JSON.stringify({
                v: peerInvitationAcceptVersionFor(key!),
                code,
                cardUrl,
                token: `iflp_${'x'.repeat(40)}`,
                issuedAt: new Date().toISOString(),
            });
            return { body, signature: signPeerInvitationAcceptance(body, key!) };
        }

        it('a body of the wrong shape, or a workspace that does not exist, is refused before any lookup', async () => {
            expect(
                await acceptPeerInvitationAtInviter({ tenantSlug: A, body: '{"v":1}', signature: null, requestId: 't' }, { fetchImpl }),
            ).toMatchObject({ ok: false, status: 400, reason: 'BODY_MALFORMED' });
            const code = (await invite(A)).split('#')[1];
            const { body, signature } = await signed(code, B, inflectA2aIdentity(ORIGIN, B));
            expect(
                await acceptPeerInvitationAtInviter({ tenantSlug: 'peer-invite-nobody', body, signature, requestId: 't' }, { fetchImpl }),
            ).toMatchObject({ ok: false, status: 404, reason: 'TENANT_UNKNOWN' });
        });

        it("an acceptor whose card cannot be read, or names no key, is refused and the invitation stays pending", async () => {
            const code = (await invite(A)).split('#')[1];
            const unread = await signed(code, B, inflectA2aIdentity(ORIGIN, 'nobody'));
            expect(
                await acceptPeerInvitationAtInviter({ tenantSlug: A, ...unread, requestId: 't' }, { fetchImpl }),
            ).toMatchObject({ ok: false, status: 403, reason: 'ACCEPTOR_CARD_UNREADABLE' });

            const keyless = await signed(code, B, STRANGER);
            expect(
                await acceptPeerInvitationAtInviter({ tenantSlug: A, ...keyless, requestId: 't' }, { fetchImpl: strangerFetch }),
            ).toMatchObject({ ok: false, status: 403, reason: 'ACCEPTOR_CARD_NAMES_NO_KEY' });

            expect(
                (await prisma.peerInvitation.findFirstOrThrow({ where: { tenantId: A, codeHash: hashPeerInvitationCode(code) } })).status,
            ).toBe('PENDING');
        });
    });
});
