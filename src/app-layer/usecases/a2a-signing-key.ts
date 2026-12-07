/**
 * THE TENANT'S OWN A2A SIGNING KEY (#3679; owner decision 2026-10-19).
 *
 * Every task a tenant sends an A2A peer, and every answer it gives one, is
 * signed with that tenant's key. This module is the ONLY reader and writer of
 * `TenantA2aSigningKey` and `TenantA2aCardSignature`
 * (`tests/guards/agent-harness-single-write-seam.test.ts`).
 *
 * ## Hybrid since post-quantum step 6 (#6091)
 *
 * A key signs with Ed25519 and ML-DSA-65 together once it holds its ML-DSA-65
 * half. A key minted before step 6 gains the half on first use: one conditional
 * claim on the key in force, which the step-5 trigger admits exactly once, and
 * one audit row from the winner. A rotation mints both halves. Every peer that
 * records the half then refuses an Ed25519-only signature from this key.
 *
 * ML-DSA signing is hedged, so the same card signed twice differs, and a peer's
 * pin covers the whole card. The card's ML-DSA signatures are therefore stored
 * (`TenantA2aCardSignature`, write-once, keyed by the SHA-256 of the exact bytes
 * signed) and reused, so the card stays byte-stable (owner decision 2026-12-07).
 * A stored signature that does not verify refuses the card. It is never
 * re-signed. Receipts and acceptances are signed fresh: their bytes are kept or
 * used once.
 *
 * ## Custody
 *
 * The seed is stored encrypted under the tenant's DEK by the Epic B manifest
 * (`ENCRYPTED_FIELDS.TenantA2aSigningKey`), so the tenant-DEK rotation, the
 * master-KEK rotation and a tenant's crypto-erasure all cover it with no code
 * of their own. It is decrypted only in `resolveTenantA2aSigningKey`, to sign,
 * and leaves this module only as a `KeyObject`. No response, audit row or log
 * line carries it.
 *
 * ## Who may change it
 *
 * Generating and rotating are `admin.tenant_lifecycle` — OWNER only, the key
 * that rotates the tenant's DEK — and refused to an API key. A signing key
 * speaks for the whole tenant to another organisation, so replacing it is the
 * same tier of act as replacing the tenant's encryption key, and above the
 * agent register key, which ADMIN and AI_ADMIN hold. READING the public half is
 * `admin.agent_registry`, because the person who hands a peer its credential
 * must also hand it the key the answers will be signed with.
 *
 * ## Rotation keeps the previous public key
 *
 * Retire-then-create, in one transaction: the key in force is stamped retired
 * and its seed NULLed (a CHECK holds "in force ⇔ seed present", a trigger makes
 * retirement final), and a fresh key takes its place. The retired row keeps its
 * public key and fingerprint, and every receipt names the fingerprint that
 * signed it, so a receipt signed before the rotation still verifies after it.
 */
import { createHash, sign as nodeSign } from 'node:crypto';

import {
    a2aMlDsaKeyFromSeed,
    a2aSigningKeyFromSeed,
    mintA2aSigningSeed,
    type A2aSigningKey,
} from '@/lib/agentic/a2a/signing-key';
import type { A2aCardSigner } from '@/lib/agentic/a2a/own-card';
import { a2aVerificationKeys, type A2aMlDsaSigningHalf } from '@/lib/agentic/a2a/signer-key';
import { verifyWithSuite } from '@/lib/security/signature-suite';
import { runInTenantContext } from '@/lib/db-context';
import { conflict, forbidden, internal } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';
import type { A2aKeyHalves } from '@/lib/agentic/a2a/signer-key';

/**
 * A key a tenant can sign with now, with its id and its ML-DSA-65 half
 * (#6091). `mlDsa` is never `null` for a key `resolveTenantA2aSigningKey`
 * returns, because the half is added on first use; it is typed nullable so the
 * signers handle an Ed25519-only key the way every verifier does.
 */
export interface TenantA2aSigningKeyInForce extends A2aSigningKey {
    readonly keyId: string;
    readonly mlDsa: A2aMlDsaSigningHalf | null;
}

const PUBLIC_SELECT = {
    id: true,
    publicKey: true,
    publicKeyMlDsa: true,
    fingerprint: true,
    createdByUserId: true,
    createdAt: true,
    retiredAt: true,
    retiredByUserId: true,
} as const;

/** How many retired keys the read returns. A tenant rotates rarely. */
const RETIRED_KEYS_SHOWN = 20;

function assertMayRead(ctx: RequestContext): void {
    if (!ctx.appPermissions.admin.agent_registry) {
        throw forbidden('Reading the A2A signing key requires admin.agent_registry');
    }
}

function assertMayRotate(ctx: RequestContext): void {
    if (!ctx.appPermissions.admin.tenant_lifecycle) {
        throw forbidden('Generating or rotating the A2A signing key requires admin.tenant_lifecycle');
    }
    if (ctx.apiKeyId) throw forbidden('The A2A signing key is generated and rotated by a person, not by an API key');
}

/**
 * The public half of the tenant's keys: the one in force (or `null` — A2A then
 * refuses both ways) and the retired ones, newest first.
 */
export async function getTenantA2aSigningKeys(ctx: RequestContext) {
    assertMayRead(ctx);
    return runInTenantContext(ctx, async (db) => {
        const current = await db.tenantA2aSigningKey.findFirst({
            where: { tenantId: ctx.tenantId, retiredAt: null },
            select: PUBLIC_SELECT,
        });
        const retired = await db.tenantA2aSigningKey.findMany({
            where: { tenantId: ctx.tenantId, retiredAt: { not: null } },
            orderBy: { retiredAt: 'desc' },
            take: RETIRED_KEYS_SHOWN,
            select: PUBLIC_SELECT,
        });
        return { current, retired, canRotate: Boolean(ctx.appPermissions.admin.tenant_lifecycle) };
    });
}

/**
 * Generate the tenant's first key, or rotate to a fresh one. Audited either
 * way; the audit row carries fingerprints, never key material.
 */
export async function rotateTenantA2aSigningKey(ctx: RequestContext) {
    assertMayRotate(ctx);
    const seed = mintA2aSigningSeed();
    const key = a2aSigningKeyFromSeed(seed);
    if (!key) throw internal('A freshly minted A2A signing seed did not build a key');
    // A new key is hybrid from birth (#6091): both halves, both seeds.
    const mlDsaSeed = mintA2aSigningSeed();
    const mlDsa = a2aMlDsaKeyFromSeed(mlDsaSeed);
    if (!mlDsa) throw internal('A freshly minted ML-DSA-65 seed did not build a key');

    return runInTenantContext(ctx, async (db) => {
        const previous = await db.tenantA2aSigningKey.findFirst({
            where: { tenantId: ctx.tenantId, retiredAt: null },
            select: { id: true, fingerprint: true },
        });
        if (previous) {
            // A claim, not a blind write: of two rotations racing, one retires
            // the key and the other is told so, rather than tripping the
            // "retired stays retired" trigger as a 500.
            const claimed = await db.tenantA2aSigningKey.updateMany({
                where: { id: previous.id, tenantId: ctx.tenantId, retiredAt: null },
                // Both seeds go: a retired key can verify and never sign again.
                data: { retiredAt: new Date(), retiredByUserId: ctx.userId, privateKeySeed: null, privateKeySeedMlDsa: null },
            });
            if (claimed.count !== 1) throw conflict('The signing key was rotated by somebody else first');
        }
        const created = await db.tenantA2aSigningKey.create({
            data: {
                tenantId: ctx.tenantId,
                publicKey: key.publicKeyHex,
                fingerprint: key.fingerprint,
                privateKeySeed: seed,
                publicKeyMlDsa: mlDsa.publicKeyHex,
                privateKeySeedMlDsa: mlDsaSeed,
                createdByUserId: ctx.userId,
            },
            select: PUBLIC_SELECT,
        });
        await logEvent(db, ctx, {
            action: previous ? 'TENANT_A2A_SIGNING_KEY_ROTATED' : 'TENANT_A2A_SIGNING_KEY_GENERATED',
            entityType: 'TenantA2aSigningKey',
            entityId: created.id,
            details: previous
                ? `Rotated the tenant's A2A signing key to ${created.fingerprint}`
                : `Generated the tenant's A2A signing key ${created.fingerprint}`,
            detailsJson: {
                category: 'access',
                entityName: 'TenantA2aSigningKey',
                operation: previous ? 'rotated' : 'created',
                ...(previous ? { before: { keyId: previous.id, fingerprint: previous.fingerprint } } : {}),
                after: { keyId: created.id, fingerprint: created.fingerprint },
            },
        });
        return { current: created, retiredKeyId: previous?.id ?? null };
    });
}

/**
 * The key this tenant signs with now, or `null`, which every A2A path treats
 * as `NO_SIGNING_KEY`. Called under a system context by the inbound endpoint,
 * the dispatch pass and the card; it decrypts the seeds and nothing outside
 * this call ever holds them.
 *
 * ## The ML-DSA-65 half is added on first use (post-quantum step 6, #6091)
 *
 * A key minted before #6091 holds only its Ed25519 half. The first resolve
 * after the deploy mints its ML-DSA-65 half and CLAIMS it with a conditional
 * update (the step-5 trigger admits exactly one NULL-to-value set, on a key in
 * force); of two racing resolves one stores its half and the other reads it
 * back. From then on the key signs hybrid, and its card names the half, so
 * every peer that pinned the card re-approves it once.
 *
 * A half that does not rebuild from its seed refuses the key (`null`): a key
 * that holds a half never signs with Ed25519 alone, because every verifier
 * holding that half would refuse it.
 */
export async function resolveTenantA2aSigningKey(ctx: RequestContext): Promise<TenantA2aSigningKeyInForce | null> {
    const row = await readKeyInForce(ctx);
    if (!row?.privateKeySeed) return null;
    const key = a2aSigningKeyFromSeed(row.privateKeySeed);
    if (!key || key.fingerprint !== row.fingerprint) {
        // A seed that does not rebuild the key it was stored with is corrupt or
        // was not decrypted. Refuse rather than sign with something else.
        logger.error('a2a signing key could not be rebuilt from its stored seed', {
            component: 'a2a-signing-key',
            tenantId: ctx.tenantId,
            keyId: row.id,
        });
        return null;
    }
    const half = row.publicKeyMlDsa === null ? await addMlDsaHalf(ctx, row.id, row.fingerprint) : rebuildHalf(ctx, row);
    if (!half) return null;
    return { ...key, keyId: row.id, mlDsa: half };
}

async function readKeyInForce(ctx: RequestContext) {
    return runInTenantContext(ctx, (db) =>
        db.tenantA2aSigningKey.findFirst({
            where: { tenantId: ctx.tenantId, retiredAt: null },
            select: { id: true, fingerprint: true, privateKeySeed: true, publicKeyMlDsa: true, privateKeySeedMlDsa: true },
        }),
    );
}

/** Rebuild a stored half, or `null` (logged) when its seed does not give back its public half. */
function rebuildHalf(
    ctx: RequestContext,
    row: { id: string; publicKeyMlDsa: string | null; privateKeySeedMlDsa: string | null },
): A2aMlDsaSigningHalf | null {
    const half = row.privateKeySeedMlDsa ? a2aMlDsaKeyFromSeed(row.privateKeySeedMlDsa) : null;
    if (!half || half.publicKeyHex !== row.publicKeyMlDsa) {
        logger.error('a2a signing key ML-DSA-65 half could not be rebuilt from its stored seed', {
            component: 'a2a-signing-key',
            tenantId: ctx.tenantId,
            keyId: row.id,
        });
        return null;
    }
    return half;
}

/**
 * Mint and claim the key's ML-DSA-65 half. The claim names the key and that it
 * has no half yet, so of two racing first uses exactly one stores its half;
 * the other reads the stored one back. Audited by the winner only.
 */
async function addMlDsaHalf(ctx: RequestContext, keyId: string, fingerprint: string): Promise<A2aMlDsaSigningHalf | null> {
    const seed = mintA2aSigningSeed();
    const minted = a2aMlDsaKeyFromSeed(seed);
    if (!minted) throw internal('A freshly minted ML-DSA-65 seed did not build a key');
    const claimed = await runInTenantContext(ctx, async (db) => {
        const result = await db.tenantA2aSigningKey.updateMany({
            where: { id: keyId, tenantId: ctx.tenantId, retiredAt: null, publicKeyMlDsa: null },
            data: { publicKeyMlDsa: minted.publicKeyHex, privateKeySeedMlDsa: seed },
        });
        if (result.count === 1) {
            await logEvent(db, ctx, {
                action: 'TENANT_A2A_SIGNING_KEY_ML_DSA_HALF_ADDED',
                entityType: 'TenantA2aSigningKey',
                entityId: keyId,
                details: `Added the ML-DSA-65 half to the tenant's A2A signing key ${fingerprint}`,
                detailsJson: {
                    category: 'access',
                    entityName: 'TenantA2aSigningKey',
                    operation: 'updated',
                    after: { keyId, fingerprint, suite: 'ed25519+ml-dsa-65' },
                },
            });
        }
        return result.count === 1;
    });
    if (claimed) return minted;
    // Somebody else's first use won, or the key was retired meanwhile: read
    // what is in force now and use its half, never ours.
    const row = await readKeyInForce(ctx);
    if (!row || row.id !== keyId || row.publicKeyMlDsa === null) return null;
    return rebuildHalf(ctx, row);
}

/** Digest of exactly the bytes a card signature covers: the store's key. */
function cardMessageDigest(message: Buffer): string {
    return createHash('sha256').update(message).digest('hex');
}

/**
 * A card signer whose ML-DSA-65 half gives the SAME signature for the same
 * bytes, every time and on every replica (#6091; owner decision 2026-12-07).
 *
 * Node's ML-DSA-65 is hedged, and a pinned peer hashes the whole card,
 * signatures included, so a card re-signed on every fetch would fail every pin.
 * The first signature over a message is stored in `TenantA2aCardSignature`,
 * keyed by the key and the message's digest, and every later card reuses it.
 * Of two racing first signs, the first stored wins and both return it. A
 * stored signature that does not verify under the key is refused (the card is
 * not served), never silently replaced: it means the row or the key changed.
 */
export function stableCardSigner(ctx: RequestContext, key: TenantA2aSigningKeyInForce): A2aCardSigner {
    const half = key.mlDsa;
    if (!half) return { privateKey: key.privateKey, fingerprint: key.fingerprint, mlDsa: null };
    const verification = a2aVerificationKeys({ publicKey: key.publicKeyHex, publicKeyMlDsa: half.publicKeyHex });
    if (!verification) throw internal('The A2A signing key in force does not parse');
    const verifies = (message: Buffer, signature: Buffer) =>
        verifyWithSuite('ml-dsa-65', message, signature, verification.keys);
    return {
        privateKey: key.privateKey,
        fingerprint: key.fingerprint,
        mlDsa: {
            publicKeyHex: half.publicKeyHex,
            sign: async (message: Buffer) => {
                const messageDigest = cardMessageDigest(message);
                const stored = await readCardSignature(ctx, key.keyId, messageDigest);
                if (stored === null) {
                    const fresh = nodeSign(null, message, half.privateKey);
                    await runInTenantContext(ctx, (db) =>
                        db.tenantA2aCardSignature.createMany({
                            data: [{ tenantId: ctx.tenantId, keyId: key.keyId, messageDigest, signature: fresh.toString('hex') }],
                            skipDuplicates: true,
                        }),
                    );
                }
                const signature = stored ?? (await readCardSignature(ctx, key.keyId, messageDigest));
                if (signature === null || !verifies(message, signature)) {
                    logger.error('a stored A2A card signature does not verify under its key', {
                        component: 'a2a-signing-key',
                        tenantId: ctx.tenantId,
                        keyId: key.keyId,
                    });
                    throw internal('A stored A2A card signature does not verify under its key');
                }
                return signature;
            },
        },
    };
}

async function readCardSignature(ctx: RequestContext, keyId: string, messageDigest: string): Promise<Buffer | null> {
    const row = await runInTenantContext(ctx, (db) =>
        db.tenantA2aCardSignature.findUnique({
            where: { tenantId_keyId_messageDigest: { tenantId: ctx.tenantId, keyId, messageDigest } },
            select: { signature: true },
        }),
    );
    return row ? Buffer.from(row.signature, 'hex') : null;
}

/**
 * Public keys this tenant has held, by fingerprint — the in-force key and every
 * retired one, each with its ML-DSA-65 half when it has one (#6090). What a
 * stored OUTBOUND receipt is re-verified against.
 */
export async function tenantA2aPublicKeysByFingerprint(
    ctx: RequestContext,
    fingerprints: readonly string[],
): Promise<Map<string, A2aKeyHalves>> {
    if (fingerprints.length === 0) return new Map();
    const rows = await runInTenantContext(ctx, (db) =>
        db.tenantA2aSigningKey.findMany({
            where: { tenantId: ctx.tenantId, fingerprint: { in: [...new Set(fingerprints)] } },
            select: { fingerprint: true, publicKey: true, publicKeyMlDsa: true },
            take: 200,
        }),
    );
    return new Map(rows.map((r) => [r.fingerprint, { publicKey: r.publicKey, publicKeyMlDsa: r.publicKeyMlDsa }]));
}

/**
 * The keys the tenant's published agent card names (#3742): the most recently
 * retired one, with when it was retired. The card decides whether that is
 * still within its grace period; this only reads. The key in force comes from
 * `resolveTenantA2aSigningKey`, because the card is signed with it.
 */
export async function lastRetiredTenantA2aKey(ctx: RequestContext) {
    const row = await runInTenantContext(ctx, (db) =>
        db.tenantA2aSigningKey.findFirst({
            where: { tenantId: ctx.tenantId, retiredAt: { not: null } },
            orderBy: { retiredAt: 'desc' },
            select: { publicKey: true, publicKeyMlDsa: true, fingerprint: true, retiredAt: true },
        }),
    );
    if (!row?.retiredAt) return null;
    return {
        publicKeyHex: row.publicKey,
        publicKeyMlDsa: row.publicKeyMlDsa,
        fingerprint: row.fingerprint,
        retiredAt: row.retiredAt,
    };
}

/** The in-force public key only — what a peer is handed. `null` when none. */
export async function currentTenantA2aPublicKey(ctx: RequestContext) {
    return runInTenantContext(ctx, (db) =>
        db.tenantA2aSigningKey.findFirst({
            where: { tenantId: ctx.tenantId, retiredAt: null },
            select: { publicKey: true, publicKeyMlDsa: true, fingerprint: true },
        }),
    );
}
