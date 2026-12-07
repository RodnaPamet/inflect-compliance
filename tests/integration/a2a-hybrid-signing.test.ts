/**
 * Post-quantum step 6 (#6091): a workspace's A2A key signs hybrid, against a
 * real database, through the real usecases.
 *
 *   1. FIRST USE: a key minted before #6091 (Ed25519 only) gains its ML-DSA-65
 *      half the first time it is resolved, exactly once even under racing
 *      resolves, audited once; a rotation mints both halves.
 *   2. THE CARD IS STABLE: Node's ML-DSA-65 is hedged, so the card's ML-DSA
 *      signatures are stored and reused (owner decision 2026-12-07). Every
 *      variant served twice is the same bytes, verifies under both halves, and
 *      is refused under the Ed25519 half alone. A stored signature that does
 *      not verify refuses the card rather than serve one no peer accepts.
 *   3. THE STORE is write-once, and app_user may only read and insert it.
 */
import { MembershipStatus, Prisma, PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { hashForLookup } from '@/lib/security/encryption';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import {
    resolveTenantA2aSigningKey,
    rotateTenantA2aSigningKey,
} from '@/app-layer/usecases/a2a-signing-key';
import { getTenantA2aAgentCard, getTenantA2aHostConsumerCard } from '@/app-layer/usecases/a2a-agent-card';
import { verifyInflectAgentCard, verifyInflectCardJws } from '@/lib/agentic/a2a/own-card';
import { a2aSigningKeyFromSeed, mintA2aSigningSeed } from '@/lib/agentic/a2a/signing-key';
import { hashAgentCard, type AgentCard } from '@/lib/agentic/peer-agent-card';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';

const mockA2aOrigin = 'https://inflect.test';
jest.mock('@/lib/agentic/a2a/origin', () => ({ inflectA2aOrigin: () => mockA2aOrigin }));
// The host-consumer card is served only where the deployment admits host consumers.
jest.mock('@/lib/agentic/a2a/host-consumer', () => {
    const actual = jest.requireActual('@/lib/agentic/a2a/host-consumer');
    return { ...actual, hostConsumersAdmitted: () => true };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const T1 = 'a2a-hybrid-sign-one';
const T2 = 'a2a-hybrid-sign-two';
const ALL_TENANTS = [T1, T2];
const email = `owner@${T1}.test`;
let ownerUserId = '';

const ctx = (): RequestContext => makeRequestContext('OWNER', { tenantId: T1, tenantSlug: T1, userId: ownerUserId });

async function clearOwnRows(): Promise<void> {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantA2aCardSignature" WHERE "tenantId" = ANY($1::text[])`, ALL_TENANTS);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantA2aSigningKey" WHERE "tenantId" = ANY($1::text[])`, ALL_TENANTS);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantSecuritySettings" WHERE "tenantId" = ANY($1::text[])`, ALL_TENANTS);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, ALL_TENANTS);
    });
    await deleteAuditRowsForTenants(prisma, ALL_TENANTS);
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(email) } });
    await prisma.tenant.deleteMany({ where: { id: { in: ALL_TENANTS } } });
}

/** Retire whatever is in force and plant an Ed25519-only key, as every key minted before #6091 is. */
async function plantEd25519OnlyKey(): Promise<{ keyId: string; publicKeyHex: string }> {
    await prisma.$executeRawUnsafe(
        `UPDATE "TenantA2aSigningKey" SET "retiredAt" = now(), "retiredByUserId" = $2, "privateKeySeed" = NULL, "privateKeySeedMlDsa" = NULL
          WHERE "tenantId" = $1 AND "retiredAt" IS NULL`,
        T1,
        ownerUserId,
    );
    const seed = mintA2aSigningSeed();
    const key = a2aSigningKeyFromSeed(seed)!;
    // Through the app's client, so the seed is encrypted as the usecase stores it.
    const row = await runInTenantContext(ctx(), (db) =>
        db.tenantA2aSigningKey.create({
            data: { tenantId: T1, publicKey: key.publicKeyHex, fingerprint: key.fingerprint, privateKeySeed: seed, createdByUserId: ownerUserId },
            select: { id: true },
        }),
    );
    return { keyId: row.id, publicKeyHex: key.publicKeyHex };
}

beforeAll(async () => {
    await clearOwnRows();
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1 } });
    await prisma.tenant.create({ data: { id: T2, name: T2, slug: T2 } });
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
    ownerUserId = user.id;
    await prisma.tenantMembership.create({ data: { tenantId: T1, userId: user.id, role: Role.OWNER, status: MembershipStatus.ACTIVE } });
    await prisma.tenantSecuritySettings.upsert({
        where: { tenantId: T1 },
        create: { tenantId: T1, a2aHostConsumersEnabled: true },
        update: { a2aHostConsumersEnabled: true },
    });
});

afterAll(async () => {
    await clearOwnRows();
    await prisma.$disconnect();
});

describe('1. the key gains its half', () => {
    it('on first use, once, audited once, and every later resolve signs with that same half', async () => {
        const { keyId } = await plantEd25519OnlyKey();
        const first = await resolveTenantA2aSigningKey(ctx());
        expect(first?.keyId).toBe(keyId);
        expect(first?.mlDsa?.publicKeyHex).toMatch(/^[0-9a-f]{3904}$/);
        const row = await prisma.tenantA2aSigningKey.findUniqueOrThrow({ where: { id: keyId } });
        expect(row.publicKeyMlDsa).toBe(first!.mlDsa!.publicKeyHex);
        expect(row.privateKeySeedMlDsa).toMatch(/^v[12]:/);
        const again = await resolveTenantA2aSigningKey(ctx());
        expect(again?.mlDsa?.publicKeyHex).toBe(first!.mlDsa!.publicKeyHex);
        const audits = await prisma.auditLog.count({ where: { tenantId: T1, action: 'TENANT_A2A_SIGNING_KEY_ML_DSA_HALF_ADDED', entityId: keyId } });
        expect(audits).toBe(1);
    });

    it('under racing first uses, exactly one half is stored and every resolve returns it', async () => {
        const { keyId } = await plantEd25519OnlyKey();
        const resolved = await Promise.all(Array.from({ length: 4 }, () => resolveTenantA2aSigningKey(ctx())));
        const halves = new Set(resolved.map((k) => k?.mlDsa?.publicKeyHex));
        expect(halves.size).toBe(1);
        const row = await prisma.tenantA2aSigningKey.findUniqueOrThrow({ where: { id: keyId } });
        expect([...halves][0]).toBe(row.publicKeyMlDsa);
        const audits = await prisma.auditLog.count({ where: { tenantId: T1, action: 'TENANT_A2A_SIGNING_KEY_ML_DSA_HALF_ADDED', entityId: keyId } });
        expect(audits).toBe(1);
    });

    it('a rotation mints both halves, and retires both seeds of the key it replaces', async () => {
        const before = await resolveTenantA2aSigningKey(ctx());
        const rotated = await rotateTenantA2aSigningKey(ctx());
        expect(rotated.current.publicKeyMlDsa).toMatch(/^[0-9a-f]{3904}$/);
        const retired = await prisma.tenantA2aSigningKey.findUniqueOrThrow({ where: { id: before!.keyId } });
        expect(retired).toMatchObject({ privateKeySeed: null, privateKeySeedMlDsa: null, publicKeyMlDsa: before!.mlDsa!.publicKeyHex });
        const now = await resolveTenantA2aSigningKey(ctx());
        expect(now?.mlDsa?.publicKeyHex).toBe(rotated.current.publicKeyMlDsa);
    });
});

describe('2. the card is the same bytes on every fetch', () => {
    const variants = {
        peer: () => getTenantA2aAgentCard({ tenantSlug: T1, requestId: 'r' }),
        host: () => getTenantA2aHostConsumerCard({ tenantSlug: T1, requestId: 'r' }),
        v1: () => getTenantA2aHostConsumerCard({ tenantSlug: T1, requestId: 'r', version: '1.0' }),
    } as const;

    it.each(Object.keys(variants) as Array<keyof typeof variants>)('the %s card: stable, hybrid, and not an Ed25519 card', async (variant) => {
        await rotateTenantA2aSigningKey(ctx());
        const key = await resolveTenantA2aSigningKey(ctx());
        const halves = { publicKey: key!.publicKeyHex, publicKeyMlDsa: key!.mlDsa!.publicKeyHex };
        const [a, b] = await Promise.all([variants[variant](), variants[variant]()]);
        const c = await variants[variant]();
        expect(JSON.stringify(b)).toBe(JSON.stringify(a));
        expect(JSON.stringify(c)).toBe(JSON.stringify(a));
        expect(hashAgentCard(c as unknown as AgentCard).cardHash).toBe(hashAgentCard(a as unknown as AgentCard).cardHash);
        expect(verifyInflectCardJws(a, halves)).toBe(true);
        // The JWS list carries one entry per half; a stock client holding only the
        // Ed25519 half checks the EdDSA entry, and a verifier holding both checks both.
        const algs = ((a as Record<string, unknown>).signatures as Array<{ protected: string }>).map(
            (s) => (JSON.parse(Buffer.from(s.protected, 'base64url').toString('utf8')) as { alg: string }).alg,
        );
        expect(algs).toEqual(['EdDSA', 'ML-DSA-65']);
        if (variant !== 'v1') {
            expect(verifyInflectAgentCard(a, halves)).toEqual({ ok: true });
            expect(verifyInflectAgentCard(a, halves.publicKey).ok).toBe(false);
        }
        // Two stored signatures per card, for this key: its own and its ML-DSA JWS.
        const stored = await prisma.tenantA2aCardSignature.count({ where: { tenantId: T1, keyId: key!.keyId } });
        expect(stored).toBe(2);
    });

    it('a stored signature that does not verify refuses the card, and is never replaced', async () => {
        await rotateTenantA2aSigningKey(ctx());
        const key = await resolveTenantA2aSigningKey(ctx());
        await getTenantA2aAgentCard({ tenantSlug: T1, requestId: 'r' });
        const rows = await prisma.tenantA2aCardSignature.findMany({ where: { tenantId: T1, keyId: key!.keyId }, select: { id: true } });
        // Replace one with a well-shaped signature over nothing (as a superuser, past the trigger).
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`UPDATE "TenantA2aCardSignature" SET "signature" = $2 WHERE "id" = $1`, rows[0].id, '07'.repeat(3309));
        });
        await expect(getTenantA2aAgentCard({ tenantSlug: T1, requestId: 'r' })).rejects.toThrow(/does not verify/);
        const after = await prisma.tenantA2aCardSignature.findUniqueOrThrow({ where: { id: rows[0].id } });
        expect(after.signature).toBe('07'.repeat(3309));
    });
});

describe('3. the store', () => {
    it("is one tenant's: under app_user, another tenant reads none of its rows and cannot write one for it", async () => {
        const row = await prisma.tenantA2aCardSignature.findFirstOrThrow({ where: { tenantId: T1 } });
        const asTenant = <T>(tenantId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
            prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
                await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
                return fn(tx);
            });
        const own = await asTenant(T1, (tx) =>
            tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "TenantA2aCardSignature" WHERE "tenantId" = $1`, T1),
        );
        expect(Number(own[0].n)).toBeGreaterThan(0);
        const foreign = await asTenant(T2, (tx) =>
            tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "TenantA2aCardSignature" WHERE "tenantId" = $1`, T1),
        );
        expect(Number(foreign[0].n)).toBe(0);
        await expect(
            asTenant(T2, (tx) =>
                tx.$executeRawUnsafe(
                    `INSERT INTO "TenantA2aCardSignature" ("id","tenantId","keyId","messageDigest","signature") VALUES ('xt',$1,$2,$3,$4)`,
                    T1,
                    row.keyId,
                    'a'.repeat(64),
                    '0a'.repeat(3309),
                ),
            ),
        ).rejects.toThrow(/row-level security/);
    });

    it('is write-once, and app_user may read and insert but never update or delete', async () => {
        const row = await prisma.tenantA2aCardSignature.findFirstOrThrow({ where: { tenantId: T1 } });
        await expect(
            prisma.$executeRawUnsafe(`UPDATE "TenantA2aCardSignature" SET "signature" = $2 WHERE "id" = $1`, row.id, '08'.repeat(3309)),
        ).rejects.toThrow(/write-once/);
        await expect(
            prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
                await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, T1);
                await tx.$executeRawUnsafe(`DELETE FROM "TenantA2aCardSignature" WHERE "id" = $1`, row.id);
            }),
        ).rejects.toThrow(/permission denied/);
        await expect(
            prisma.$executeRawUnsafe(`INSERT INTO "TenantA2aCardSignature" ("id","tenantId","keyId","messageDigest","signature") VALUES ('x',$1,$2,'zz',$3)`, T1, row.keyId, '09'.repeat(3309)),
        ).rejects.toThrow(/TenantA2aCardSignature_shape/);
    });
});
