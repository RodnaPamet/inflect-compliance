/**
 * HYBRID A2A SIGNING, FOR TESTS (post-quantum step 5, #6090).
 *
 * These helpers make what a hybrid signer sends, by the formats the readers
 * specify, independently of `src/`'s own signers (#6091), so the readers are
 * proved against bytes the product did not make, including the downgrades it
 * never makes. `memoCardSigner` is the test twin of `stableCardSigner`.
 */
import { randomBytes } from 'node:crypto';

import { canonicalJson } from '@/lib/canonical-json';
import { a2aMlDsaKeyFromSeed, a2aSigningKeyFromSeed, type A2aMlDsaKey, type A2aSigningKey } from '@/lib/agentic/a2a/signing-key';
import { INFLECT_AGENT_CARD_VERSION, type A2aCardSigner } from '@/lib/agentic/a2a/own-card';
import { signWithSuite } from '@/lib/security/signature-suite';

export interface HybridKey {
    readonly ed: A2aSigningKey;
    readonly ml: A2aMlDsaKey;
    /** Both halves as a verifier takes them. */
    readonly halves: { readonly publicKey: string; readonly publicKeyMlDsa: string };
    /** Both private halves as `signA2aReceipt` takes them. */
    readonly signing: { readonly ed25519: A2aSigningKey['privateKey']; readonly mlDsa65: A2aMlDsaKey['privateKey'] };
}

export function newHybridKey(edSeed = randomBytes(32).toString('hex'), mlSeed = randomBytes(32).toString('hex')): HybridKey {
    const ed = a2aSigningKeyFromSeed(edSeed);
    const ml = a2aMlDsaKeyFromSeed(mlSeed);
    if (!ed || !ml) throw new Error('hybrid test key: could not build a key');
    return {
        ed,
        ml,
        halves: { publicKey: ed.publicKeyHex, publicKeyMlDsa: ml.publicKeyHex },
        signing: { ed25519: ed.privateKey, mlDsa65: ml.privateKey },
    };
}

const SIGNATURE_MEMBER = 'x-inflect-signature';
const JWS_MEMBER = 'signatures';

function withoutSignatures(card: Record<string, unknown>): Record<string, unknown> {
    const c = { ...card };
    delete c[SIGNATURE_MEMBER];
    delete c[JWS_MEMBER];
    return c;
}

function jws(card: Record<string, unknown>, alg: 'EdDSA' | 'ML-DSA-65', key: HybridKey) {
    const header = { alg, typ: 'JOSE', kid: key.ed.fingerprint };
    const protectedHeader = Buffer.from(canonicalJson(header), 'utf8').toString('base64url');
    const body = { ...card };
    delete body[JWS_MEMBER];
    const input = Buffer.from(
        `${protectedHeader}.${Buffer.from(canonicalJson(body), 'utf8').toString('base64url')}`,
        'ascii',
    );
    const sig =
        alg === 'EdDSA'
            ? signWithSuite('ed25519', input, { ed25519: key.ed.privateKey })
            : signWithSuite('ml-dsa-65', input, { 'ml-dsa-65': key.ml.privateKey });
    return { protected: protectedHeader, signature: sig.toString('base64url') };
}

/**
 * Sign an UNSIGNED Inflect card as a step-6 workspace would: the CURRENT key
 * entry already names `publicKeyMlDsa`, `x-inflect-signature` is
 * `Ed25519+ML-DSA-65` over the card's signed bytes, and `signatures` holds an
 * EdDSA and an ML-DSA-65 JWS. `opts` produce the downgrades the readers refuse.
 */
export function signCardHybrid(
    unsigned: Record<string, unknown>,
    key: HybridKey,
    opts: { readonly edOnly?: boolean; readonly jws?: 'both' | 'ed-only' | 'none' } = {},
): Record<string, unknown> {
    const signedBytes = Buffer.from(`${INFLECT_AGENT_CARD_VERSION}\n${canonicalJson(withoutSignatures(unsigned))}`, 'utf8');
    const value = opts.edOnly
        ? signWithSuite('ed25519', signedBytes, { ed25519: key.ed.privateKey }).toString('hex')
        : signWithSuite('ed25519+ml-dsa-65', signedBytes, { ed25519: key.ed.privateKey, 'ml-dsa-65': key.ml.privateKey }).toString('hex');
    const signed: Record<string, unknown> = {
        ...unsigned,
        [SIGNATURE_MEMBER]: { alg: opts.edOnly ? 'Ed25519' : 'Ed25519+ML-DSA-65', keyFingerprint: key.ed.fingerprint, value },
    };
    const mode = opts.jws ?? 'both';
    if (mode === 'none') return signed;
    const entries = [jws(signed, 'EdDSA', key)];
    if (mode === 'both') entries.push(jws(signed, 'ML-DSA-65', key));
    return { ...signed, [JWS_MEMBER]: entries };
}

/** An invitation acceptance signature, version 2: base64url of the hybrid signature over the exact body. */
export function signAcceptanceHybrid(body: string, key: HybridKey): string {
    return signWithSuite('ed25519+ml-dsa-65', Buffer.from(body, 'utf8'), {
        ed25519: key.ed.privateKey,
        'ml-dsa-65': key.ml.privateKey,
    }).toString('base64url');
}

/**
 * A card signer for a hybrid test key whose ML-DSA half returns the SAME
 * signature for the same bytes (#6091), as `stableCardSigner` does in
 * production by storing the first one. `signs` counts the fresh signatures, so
 * a test can see the store being reused.
 */
export function memoCardSigner(key: HybridKey): A2aCardSigner & { readonly signs: () => number } {
    const memo = new Map<string, Buffer>();
    let fresh = 0;
    return {
        privateKey: key.ed.privateKey,
        fingerprint: key.ed.fingerprint,
        mlDsa: {
            publicKeyHex: key.ml.publicKeyHex,
            sign: async (message: Buffer) => {
                const k = message.toString('base64');
                const hit = memo.get(k);
                if (hit) return hit;
                fresh += 1;
                const sig = signWithSuite('ml-dsa-65', message, { 'ml-dsa-65': key.ml.privateKey });
                memo.set(k, sig);
                return sig;
            },
        },
        signs: () => fresh,
    };
}
