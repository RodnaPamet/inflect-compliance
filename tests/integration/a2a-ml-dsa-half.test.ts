/**
 * Post-quantum step 5 (#6090): A2A keys gain room for an ML-DSA-65 half, against
 * a real database, through the real usecases.
 *
 *   1. A PEER'S HALF comes from its card or beside a pasted key, is recorded
 *      once when a person approves a card whose CURRENT key (the registered
 *      one) now names it, and a card that then drops it is not approved.
 *   2. THE TRIGGERS: a peer's half and a workspace key's half are never
 *      replaced or removed; a workspace key's ML-DSA seed admits the rotation
 *      sweeps' re-wrap and is cleared at retirement; a retired key gets no half.
 *   3. A HYBRID RECEIPT is kept with its half, re-verifies as hybrid, reads as
 *      such, and its half is write-once with the rest of the row.
 */
import { randomUUID } from 'node:crypto';

import { MembershipStatus, PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { hashForLookup } from '@/lib/security/encryption';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { approvePeerAgentCard, readPeerAgentCard, registerPeerAgent } from '@/app-layer/usecases/peer-agents';
import { listPeerMessages, recordA2aMessage } from '@/app-layer/usecases/a2a-messages';
import { buildInflectAgentCard } from '@/lib/agentic/a2a/own-card';
import { A2A_RECEIPT_VERSION_V2, a2aBodyDigest, signA2aReceipt } from '@/lib/agentic/a2a/receipt';
import { a2aMlDsaKeyFromSeed } from '@/lib/agentic/a2a/signing-key';
import type { RequestContext } from '@/app-layer/types';
import { newHybridKey, signCardHybrid, type HybridKey } from '../helpers/a2a-hybrid';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const T1 = 'a2a-ml-dsa-one';
const ALL_TENANTS = [T1];
const email = `owner@${T1}.test`;
let ownerUserId = '';
let vendorId = '';

const ctx = (): RequestContext => makeRequestContext('OWNER', { tenantId: T1, tenantSlug: T1, userId: ownerUserId });

let served: Record<string, unknown> = {};
const seam = { fetchImpl: jest.fn(async () => new Response(JSON.stringify(served), { status: 200 })) };

/** An Inflect-style card for `key`, with or without its ML-DSA half, signed as a step-6 workspace would. */
function cardOf(key: HybridKey, withHalf: boolean, signed: 'hybrid' | 'ed25519' = withHalf ? 'hybrid' : 'ed25519') {
    const card = buildInflectAgentCard({
        origin: 'https://other.inflect.example',
        tenantSlug: 'partner',
        current: { publicKeyHex: key.ed.publicKeyHex, fingerprint: key.ed.fingerprint },
        previous: null,
        now: new Date('2026-12-06T12:00:00Z'),
    });
    const unsigned = withHalf
        ? {
              ...card,
              'x-inflect': {
                  ...card['x-inflect'],
                  signingKeys: card['x-inflect'].signingKeys.map((k) => ({ ...k, publicKeyMlDsa: key.ml.publicKeyHex })),
              },
          }
        : card;
    return signCardHybrid(
        unsigned as unknown as Record<string, unknown>,
        key,
        signed === 'hybrid' ? {} : { edOnly: true, jws: 'ed-only' },
    );
}

async function approveServed(peerId: string) {
    const review = await readPeerAgentCard(ctx(), peerId, seam);
    const hash = review.live.readable ? review.live.hashes.cardHash : '';
    return approvePeerAgentCard(ctx(), peerId, { expectedCardHash: hash }, seam);
}

async function clearOwnRows(): Promise<void> {
    const t = { tenantId: { in: ALL_TENANTS } };
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "PeerAgentMessage" WHERE "tenantId" = ANY($1::text[])`, ALL_TENANTS);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantA2aSigningKey" WHERE "tenantId" = ANY($1::text[])`, ALL_TENANTS);
        await tx.$executeRawUnsafe(`DELETE FROM "PeerAgent" WHERE "tenantId" = ANY($1::text[])`, ALL_TENANTS);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, ALL_TENANTS);
    });
    await prisma.vendor.deleteMany({ where: t });
    await deleteAuditRowsForTenants(prisma, ALL_TENANTS);
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(email) } });
    await prisma.tenant.deleteMany({ where: { id: { in: ALL_TENANTS } } });
}

beforeAll(async () => {
    await clearOwnRows();
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1 } });
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
    ownerUserId = user.id;
    await prisma.tenantMembership.create({ data: { tenantId: T1, userId: user.id, role: Role.OWNER, status: MembershipStatus.ACTIVE } });
    vendorId = (await prisma.vendor.create({ data: { tenantId: T1, name: 'Partner' } })).id;
});

afterAll(async () => {
    await clearOwnRows();
    await prisma.$disconnect();
});

const register = (cardUrl: string, extra: Record<string, unknown> = {}) =>
    registerPeerAgent(ctx(), { name: 'Partner', cardUrl, ownerUserId, vendorId, riskTier: 'MODERATE', ...extra }, seam);

describe('1. a peer\'s ML-DSA half', () => {
    it('is read from a hybrid card at registration', async () => {
        const key = newHybridKey();
        served = cardOf(key, true);
        const { peer } = await register('https://other.inflect.example/api/a2a/p1/agent-card.json');
        const row = await prisma.peerAgent.findUniqueOrThrow({ where: { id: peer.id } });
        expect(row.signingPublicKey).toBe(key.ed.publicKeyHex);
        expect(row.signingPublicKeyMlDsa).toBe(key.ml.publicKeyHex);
    });

    it('is recorded once, at approval, when the registered key\'s card starts naming it; a card that drops it is refused', async () => {
        const key = newHybridKey();
        served = cardOf(key, false);
        const { peer } = await register('https://other.inflect.example/api/a2a/p2/agent-card.json');
        await approveServed(peer.id);
        expect((await prisma.peerAgent.findUniqueOrThrow({ where: { id: peer.id } })).signingPublicKeyMlDsa).toBeNull();

        // The peer's workspace starts signing hybrid (step 6): same Ed25519 key, now with its half.
        served = cardOf(key, true);
        const approved = await approveServed(peer.id);
        expect(approved).toMatchObject({ alreadyPinned: false });
        expect((await prisma.peerAgent.findUniqueOrThrow({ where: { id: peer.id } })).signingPublicKeyMlDsa).toBe(
            key.ml.publicKeyHex,
        );
        const audit = await prisma.auditLog.findFirst({
            where: { tenantId: T1, entityId: peer.id, action: 'PEER_AGENT_CARD_APPROVED' },
            orderBy: { createdAt: 'desc' },
        });
        expect(JSON.stringify(audit?.detailsJson)).toContain('"signingKeyGainedMlDsaHalf":true');
        expect(JSON.stringify(audit?.detailsJson)).not.toContain(key.ml.publicKeyHex.slice(0, 64));

        // The card drops the half again: a downgrade, not approved.
        served = cardOf(key, false);
        await expect(approveServed(peer.id)).rejects.toThrow(/no longer names the ML-DSA-65 half/);
        expect((await prisma.peerAgent.findUniqueOrThrow({ where: { id: peer.id } })).signingPublicKeyMlDsa).toBe(
            key.ml.publicKeyHex,
        );
    });

    it('may be pasted beside a pasted key, never alone, and must be an ML-DSA-65 key', async () => {
        const key = newHybridKey();
        served = { protocolVersion: '0.3.0', name: 'Other', description: 'x', url: 'https://agents.other.example/a2a' };
        const { peer } = await register('https://agents.other.example/card-a.json', {
            signingPublicKey: key.ed.publicKeyHex,
            signingPublicKeyMlDsa: key.ml.publicKeyHex.toUpperCase().replace(/(.{64})/g, '$1\n'),
        });
        expect((await prisma.peerAgent.findUniqueOrThrow({ where: { id: peer.id } })).signingPublicKeyMlDsa).toBe(
            key.ml.publicKeyHex,
        );
        await expect(
            register('https://agents.other.example/card-b.json', { signingPublicKeyMlDsa: key.ml.publicKeyHex }),
        ).rejects.toThrow();
        await expect(
            register('https://agents.other.example/card-c.json', { signingPublicKey: key.ed.publicKeyHex, signingPublicKeyMlDsa: 'ab'.repeat(10) }),
        ).rejects.toThrow(/not an ML-DSA-65 public key/);
    });
});

describe('2. the triggers', () => {
    it('a peer\'s half is never replaced or removed', async () => {
        const row = await prisma.peerAgent.findFirstOrThrow({ where: { tenantId: T1, signingPublicKeyMlDsa: { not: null } } });
        const other = a2aMlDsaKeyFromSeed('6'.repeat(64))!.publicKeyHex;
        await expect(prisma.peerAgent.update({ where: { id: row.id }, data: { signingPublicKeyMlDsa: other } })).rejects.toThrow(
            /PEER_ML_DSA_HALF_FIXED/,
        );
        await expect(prisma.peerAgent.update({ where: { id: row.id }, data: { signingPublicKeyMlDsa: null } })).rejects.toThrow(
            /PEER_ML_DSA_HALF_FIXED/,
        );
        await expect(
            prisma.peerAgent.update({ where: { id: row.id }, data: { signingPublicKeyMlDsa: 'zz' } }),
        ).rejects.toThrow();
    });

    it('a workspace key\'s half is set once with its seed, re-wrapped, cleared at retirement, and never given to a retired key', async () => {
        const key = newHybridKey();
        const id = randomUUID();
        const insert = (keyId: string, pub: string, fp: string) =>
            prisma.$executeRawUnsafe(
                `INSERT INTO "TenantA2aSigningKey" ("id","tenantId","publicKey","fingerprint","privateKeySeed","createdByUserId","updatedAt")
                 VALUES ($1,$2,$3,$4,'v2:seed',$5,now())`,
                keyId,
                T1,
                pub,
                fp,
                ownerUserId,
            );
        await insert(id, key.ed.publicKeyHex, key.ed.fingerprint);
        const set = (sql: string, ...args: unknown[]) => prisma.$executeRawUnsafe(sql, id, ...args);

        // A half without its seed breaks the in-force shape.
        await expect(set(`UPDATE "TenantA2aSigningKey" SET "publicKeyMlDsa" = $2 WHERE "id" = $1`, key.ml.publicKeyHex)).rejects.toThrow();
        await set(
            `UPDATE "TenantA2aSigningKey" SET "publicKeyMlDsa" = $2, "privateKeySeedMlDsa" = 'v1:ml' WHERE "id" = $1`,
            key.ml.publicKeyHex,
        );
        // The rotation sweeps' re-wrap of the ML-DSA seed is admitted; any other change is not.
        await set(`UPDATE "TenantA2aSigningKey" SET "privateKeySeedMlDsa" = 'v2:ml' WHERE "id" = $1`);
        await expect(set(`UPDATE "TenantA2aSigningKey" SET "privateKeySeedMlDsa" = 'plain' WHERE "id" = $1`)).rejects.toThrow(
            /ML-DSA-65 seed cannot be replaced/,
        );
        const other = a2aMlDsaKeyFromSeed('7'.repeat(64))!.publicKeyHex;
        await expect(set(`UPDATE "TenantA2aSigningKey" SET "publicKeyMlDsa" = $2 WHERE "id" = $1`, other)).rejects.toThrow(
            /A2A_KEY_ML_DSA_HALF_FIXED/,
        );
        // Retirement must clear both seeds; the public half stays.
        await expect(
            set(`UPDATE "TenantA2aSigningKey" SET "retiredAt" = now(), "retiredByUserId" = $2, "privateKeySeed" = NULL WHERE "id" = $1`, ownerUserId),
        ).rejects.toThrow();
        await set(
            `UPDATE "TenantA2aSigningKey" SET "retiredAt" = now(), "retiredByUserId" = $2, "privateKeySeed" = NULL, "privateKeySeedMlDsa" = NULL WHERE "id" = $1`,
            ownerUserId,
        );
        const retired = await prisma.tenantA2aSigningKey.findUniqueOrThrow({ where: { id } });
        expect(retired.publicKeyMlDsa).toBe(key.ml.publicKeyHex);

        // A retired key without a half is never given one.
        const bare = newHybridKey();
        const bareId = randomUUID();
        await insert(bareId, bare.ed.publicKeyHex, bare.ed.fingerprint);
        await prisma.$executeRawUnsafe(
            `UPDATE "TenantA2aSigningKey" SET "retiredAt" = now(), "retiredByUserId" = $2, "privateKeySeed" = NULL WHERE "id" = $1`,
            bareId,
            ownerUserId,
        );
        await expect(
            prisma.$executeRawUnsafe(`UPDATE "TenantA2aSigningKey" SET "publicKeyMlDsa" = $2 WHERE "id" = $1`, bareId, bare.ml.publicKeyHex),
        ).rejects.toThrow(/A2A_KEY_ML_DSA_HALF_ON_RETIRED/);
    });
});

describe('3. a hybrid receipt', () => {
    it('is kept with its half, re-verifies as hybrid, and its half is write-once', async () => {
        const peer = await prisma.peerAgent.findFirstOrThrow({ where: { tenantId: T1, signingPublicKeyMlDsa: { not: null } } });
        // The test holds no private half for the registered key, so it gives the
        // peer a fresh hybrid key it can sign with, beneath the triggers (a
        // re-registration in production): the receipt's writer and reader are
        // what is under test here, not how the key arrived.
        const key = newHybridKey();
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(
                `UPDATE "PeerAgent" SET "signingPublicKey" = $2, "signingKeyFingerprint" = $3, "signingPublicKeyMlDsa" = $4 WHERE "id" = $1`,
                peer.id,
                key.ed.publicKeyHex,
                key.ed.fingerprint,
                key.ml.publicKeyHex,
            );
        });
        const body = JSON.stringify({ jsonrpc: '2.0', id: 'r1', method: 'message/send', params: {} });
        const receipt = signA2aReceipt(
            {
                v: A2A_RECEIPT_VERSION_V2,
                kind: 'TASK',
                messageId: randomUUID(),
                relatesTo: null,
                method: 'message/send',
                sender: peer.cardUrl,
                recipient: 'https://inflect.example/api/a2a/a2a-ml-dsa-one/agent-card.json',
                issuedAt: new Date().toISOString(),
                bodyDigest: a2aBodyDigest(body),
            },
            key.signing,
        );
        // A hybrid receipt kept without its half is refused by the writer.
        await expect(
            recordA2aMessage(ctx(), {
                peerId: peer.id,
                direction: 'INBOUND',
                receipt,
                signerKeyFingerprint: key.ed.fingerprint,
                signerPublicKey: key.ed.publicKeyHex,
                body,
            }),
        ).rejects.toThrow(/hybrid receipt keeps its ML-DSA-65 half/);
        const { id } = await recordA2aMessage(ctx(), {
            peerId: peer.id,
            direction: 'INBOUND',
            receipt,
            signerKeyFingerprint: key.ed.fingerprint,
            signerPublicKey: key.ed.publicKeyHex,
            signerPublicKeyMlDsa: key.ml.publicKeyHex,
            body,
        });
        const listed = (await listPeerMessages(ctx(), peer.id)).find((m) => m.id === id);
        expect(listed).toMatchObject({ verifies: true, suite: 'ed25519+ml-dsa-65' });

        await expect(
            prisma.$executeRawUnsafe(`UPDATE "PeerAgentMessage" SET "signerPublicKeyMlDsa" = NULL WHERE "id" = $1`, id),
        ).rejects.toThrow(/write-once/);
    });
});
