/**
 * The two halves of a report-signing key (post-quantum step 4, #6089):
 *
 *   - one stored spelling of the ML-DSA-65 half, whatever whitespace or case it
 *     was pasted in, and nothing that is not 1,952 bytes of hex;
 *   - the key as the contract's verifiers take it: a string for an Ed25519 key,
 *     both halves once the row holds the second — and that form really does
 *     refuse an Ed25519-only report;
 *   - the trigger's refusals recognised by their prefix, and nothing else.
 */
import { generateKeyPairSync } from 'crypto';

import {
    HARNESS_CONTRACT_V4,
    HARNESS_CONTRACT_V5,
    rawPublicKeyHexOf,
    signReportEnvelope,
    verifySignedEnvelope,
} from '@/lib/agentic/harness-contract';
import {
    ML_DSA_65_PUBLIC_KEY_HEX_CHARS,
    ML_DSA_65_PUBLIC_KEY_INPUT_MAX_CHARS,
    mlDsaHalfDbRefusal,
    mlDsaHalfFingerprint,
    normaliseMlDsaPublicKey,
    trustedSignerKeyOf,
} from '@/lib/agentic/signer-key-halves';

const ml = generateKeyPairSync('ml-dsa-65');
const ed = generateKeyPairSync('ed25519');
const ML_HEX = rawPublicKeyHexOf(ml.publicKey);
const ED_HEX = rawPublicKeyHexOf(ed.publicKey);

describe('normaliseMlDsaPublicKey', () => {
    it('stores one spelling: lowercase, with every whitespace removed', () => {
        expect(ML_HEX).toHaveLength(ML_DSA_65_PUBLIC_KEY_HEX_CHARS);
        expect(normaliseMlDsaPublicKey(ML_HEX)).toBe(ML_HEX);
        const pasted = `  ${ML_HEX.toUpperCase().replace(/(.{64})/g, '$1\r\n')}\t`;
        expect(pasted.length).toBeLessThanOrEqual(ML_DSA_65_PUBLIC_KEY_INPUT_MAX_CHARS);
        expect(normaliseMlDsaPublicKey(pasted)).toBe(ML_HEX);
    });

    it('refuses the wrong length, a non-hex character, base64, and an Ed25519 key', () => {
        expect(normaliseMlDsaPublicKey(ML_HEX.slice(2))).toBeNull();
        expect(normaliseMlDsaPublicKey(`${ML_HEX}00`)).toBeNull();
        expect(normaliseMlDsaPublicKey(`g${ML_HEX.slice(1)}`)).toBeNull();
        expect(normaliseMlDsaPublicKey(Buffer.from(ML_HEX, 'hex').toString('base64'))).toBeNull();
        expect(normaliseMlDsaPublicKey(ED_HEX)).toBeNull();
        expect(normaliseMlDsaPublicKey('')).toBeNull();
    });
});

describe('trustedSignerKeyOf', () => {
    const body = (contract: string) => ({ contract, scan: { id: 's' } });

    it('is the Ed25519 half alone for a row without the second half', () => {
        expect(trustedSignerKeyOf({ publicKey: ED_HEX, publicKeyMlDsa: null })).toBe(ED_HEX);
    });

    it('is both halves once the row holds the second, and then refuses an Ed25519-only report', () => {
        const trusted = trustedSignerKeyOf({ publicKey: ED_HEX, publicKeyMlDsa: ML_HEX });
        expect(trusted).toEqual({ ed25519: ED_HEX, mlDsa65: ML_HEX });

        const hybrid = body(HARNESS_CONTRACT_V5);
        const signedBoth = JSON.stringify({ ...hybrid, signature: signReportEnvelope(hybrid, { ed25519: ed.privateKey, mlDsa65: ml.privateKey }) });
        expect(verifySignedEnvelope(signedBoth, [trusted])).toMatchObject({ ok: true });

        const plain = body(HARNESS_CONTRACT_V4);
        const signedEd = JSON.stringify({ ...plain, signature: signReportEnvelope(plain, { ed25519: ed.privateKey }) });
        expect(verifySignedEnvelope(signedEd, [trusted])).toMatchObject({ ok: false, reason: 'DOWNGRADED_SIGNATURE' });
        expect(verifySignedEnvelope(signedEd, [ED_HEX])).toMatchObject({ ok: true });
    });
});

describe('mlDsaHalfFingerprint', () => {
    it('is the SHA-256 of the raw bytes, so the audit row names the half without carrying it', () => {
        const fp = mlDsaHalfFingerprint(ML_HEX);
        expect(fp).toMatch(/^[0-9a-f]{64}$/);
        expect(fp).not.toBe(mlDsaHalfFingerprint(rawPublicKeyHexOf(generateKeyPairSync('ml-dsa-65').publicKey)));
    });
});

describe('mlDsaHalfDbRefusal', () => {
    it('recognises the trigger’s two prefixes and nothing else', () => {
        expect(mlDsaHalfDbRefusal(new Error('ERROR: SIGNER_KEY_ML_DSA_HALF_FIXED: a key…'))).toBe('FIXED');
        expect(mlDsaHalfDbRefusal(new Error('ERROR: SIGNER_KEY_ML_DSA_HALF_ON_REVOKED: a revoked…'))).toBe('ON_REVOKED');
        expect(mlDsaHalfDbRefusal(new Error('SIGNER_KEY_ML_DSA_HALF_FIXED without the colon'))).toBeNull();
        expect(mlDsaHalfDbRefusal('SIGNER_KEY_ML_DSA_HALF_FIXED:')).toBeNull();
    });
});
