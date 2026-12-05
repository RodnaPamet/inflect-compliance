/**
 * The signature module (#6088, post-quantum step 3).
 *
 * Three things are proved here:
 *
 *   - the runtime's ML-DSA-65 is FIPS 204's, against NIST's published ACVP
 *     vectors (key generation from a seed, and signature verification, valid
 *     and invalid), because the module adds no library and relies on Node's;
 *   - each suite signs and verifies, and a signature verifies only under the
 *     suite the verifier requires (no downgrade, no upgrade);
 *   - the hybrid verifies only when BOTH halves do.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    createPrivateKey,
    createPublicKey,
    generateKeyPairSync,
    verify as nodeVerify,
    type KeyObject,
} from 'node:crypto';
import {
    SIGNATURE_SUITES,
    signHexWithSuite,
    signWithSuite,
    suiteSignatureBytes,
    verifyHexWithSuite,
    verifyWithSuite,
    type SignatureSuite,
    type SuiteKeys,
} from '@/lib/security/signature-suite';

interface AcvpVectors {
    keyGen: Array<{ tcId: number; seed: string; pk: string }>;
    sigVer: Array<{
        tcId: number;
        testPassed: boolean;
        reason: string;
        pk: string;
        message: string;
        context: string;
        signature: string;
    }>;
}

const VECTORS: AcvpVectors = JSON.parse(
    fs.readFileSync(path.join(__dirname, '../../fixtures/ml-dsa/ml-dsa-65-acvp.json'), 'utf8'),
);

/**
 * DER prefixes for ML-DSA-65 keys (OID 2.16.840.1.101.3.4.3.18): PKCS#8 holding
 * the 32-byte seed (the seed-only form of the IETF ML-DSA key format), and the
 * SubjectPublicKeyInfo wrapping the 1,952-byte public key.
 */
const ML_DSA_65_SEED_PKCS8_PREFIX = Buffer.from('3034020100300b0609608648016503040312042280' + '20', 'hex');
const ML_DSA_65_SPKI_PREFIX = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');

const mlDsa65FromSeed = (seedHex: string): KeyObject =>
    createPrivateKey({
        key: Buffer.concat([ML_DSA_65_SEED_PKCS8_PREFIX, Buffer.from(seedHex, 'hex')]),
        format: 'der',
        type: 'pkcs8',
    });

const mlDsa65Public = (pkHex: string): KeyObject =>
    createPublicKey({
        key: Buffer.concat([ML_DSA_65_SPKI_PREFIX, Buffer.from(pkHex, 'hex')]),
        format: 'der',
        type: 'spki',
    });

const rawPublic = (key: KeyObject): string => {
    const spki = key.export({ format: 'der', type: 'spki' });
    expect(spki.subarray(0, ML_DSA_65_SPKI_PREFIX.length).equals(ML_DSA_65_SPKI_PREFIX)).toBe(true);
    return spki.subarray(ML_DSA_65_SPKI_PREFIX.length).toString('hex');
};

function keyPairs(): { priv: SuiteKeys; pub: SuiteKeys } {
    const ed = generateKeyPairSync('ed25519');
    const ml = generateKeyPairSync('ml-dsa-65');
    return {
        priv: { ed25519: ed.privateKey, 'ml-dsa-65': ml.privateKey },
        pub: { ed25519: ed.publicKey, 'ml-dsa-65': ml.publicKey },
    };
}

const MESSAGE = Buffer.from('inflect-a2a-receipt/1\n{"kind":"REQUEST"}', 'utf8');

describe('the runtime ML-DSA-65 against the NIST ACVP vectors', () => {
    it('derives the published public key from each published seed', () => {
        expect(VECTORS.keyGen.length).toBeGreaterThan(0);
        for (const t of VECTORS.keyGen) {
            expect(rawPublic(createPublicKey(mlDsa65FromSeed(t.seed)))).toBe(t.pk);
        }
    });

    it('accepts every valid signature and refuses every modified one', () => {
        expect(VECTORS.sigVer.some((t) => t.testPassed)).toBe(true);
        expect(VECTORS.sigVer.some((t) => !t.testPassed)).toBe(true);
        for (const t of VECTORS.sigVer) {
            const verdict = nodeVerify(
                null,
                Buffer.from(t.message, 'hex'),
                { key: mlDsa65Public(t.pk), context: Buffer.from(t.context, 'hex') },
                Buffer.from(t.signature, 'hex'),
            );
            expect({ tcId: t.tcId, verdict }).toEqual({ tcId: t.tcId, verdict: t.testPassed });
        }
    });

    it('the module refuses a published invalid signature under the published key', () => {
        // tcId 40 has an empty context, which is what the module signs with.
        const t = VECTORS.sigVer.find((v) => v.context === '' && !v.testPassed);
        expect(t).toBeDefined();
        expect(
            verifyWithSuite('ml-dsa-65', Buffer.from(t!.message, 'hex'), Buffer.from(t!.signature, 'hex'), {
                'ml-dsa-65': mlDsa65Public(t!.pk),
            }),
        ).toBe(false);
    });

    it('a key built from a published seed signs what its published public key verifies', () => {
        const t = VECTORS.keyGen[0];
        const sig = signWithSuite('ml-dsa-65', MESSAGE, { 'ml-dsa-65': mlDsa65FromSeed(t.seed) });
        expect(verifyWithSuite('ml-dsa-65', MESSAGE, sig, { 'ml-dsa-65': mlDsa65Public(t.pk) })).toBe(true);
    });
});

describe('signWithSuite / verifyWithSuite', () => {
    it('gives each suite its exact signature length', () => {
        expect(suiteSignatureBytes('ed25519')).toBe(64);
        expect(suiteSignatureBytes('ml-dsa-65')).toBe(3309);
        expect(suiteSignatureBytes('ed25519+ml-dsa-65')).toBe(64 + 3309);
    });

    it.each(SIGNATURE_SUITES)('signs and verifies under %s', (suite) => {
        const { priv, pub } = keyPairs();
        const sig = signWithSuite(suite, MESSAGE, priv);
        expect(sig.length).toBe(suiteSignatureBytes(suite));
        expect(verifyWithSuite(suite, MESSAGE, sig, pub)).toBe(true);
        expect(verifyWithSuite(suite, Buffer.from('another message'), sig, pub)).toBe(false);
    });

    it('verifies only under the suite the verifier requires', () => {
        const { priv, pub } = keyPairs();
        for (const signed of SIGNATURE_SUITES) {
            const sig = signWithSuite(signed, MESSAGE, priv);
            for (const required of SIGNATURE_SUITES) {
                expect({ signed, required, ok: verifyWithSuite(required, MESSAGE, sig, pub) }).toEqual({
                    signed,
                    required,
                    ok: signed === required,
                });
            }
        }
    });

    it('never accepts an Ed25519 signature where the hybrid is required', () => {
        const { priv, pub } = keyPairs();
        const hybrid = signWithSuite('ed25519+ml-dsa-65', MESSAGE, priv);
        expect(verifyWithSuite('ed25519+ml-dsa-65', MESSAGE, hybrid.subarray(0, 64), pub)).toBe(false);
        // The halves are each valid on their own, which is what makes the length check load-bearing.
        expect(verifyWithSuite('ed25519', MESSAGE, hybrid.subarray(0, 64), pub)).toBe(true);
        expect(verifyWithSuite('ml-dsa-65', MESSAGE, hybrid.subarray(64), pub)).toBe(true);
    });

    describe('the hybrid verifies only when both halves do', () => {
        const { priv, pub } = keyPairs();
        const good = signWithSuite('ed25519+ml-dsa-65', MESSAGE, priv);
        const flip = (sig: Buffer, at: number) => {
            const copy = Buffer.from(sig);
            copy[at] ^= 0x01;
            return copy;
        };

        it('refuses a wrong Ed25519 half', () => {
            expect(verifyWithSuite('ed25519+ml-dsa-65', MESSAGE, flip(good, 10), pub)).toBe(false);
        });

        it('refuses a wrong ML-DSA-65 half', () => {
            expect(verifyWithSuite('ed25519+ml-dsa-65', MESSAGE, flip(good, 64 + 100), pub)).toBe(false);
        });

        it('refuses halves signed over different messages', () => {
            const other = signWithSuite('ed25519+ml-dsa-65', Buffer.from('another message'), priv);
            const mixed = Buffer.concat([good.subarray(0, 64), other.subarray(64)]);
            expect(verifyWithSuite('ed25519+ml-dsa-65', MESSAGE, mixed, pub)).toBe(false);
        });

        it('refuses when either public key is another signer’s', () => {
            const stranger = keyPairs().pub;
            expect(
                verifyWithSuite('ed25519+ml-dsa-65', MESSAGE, good, { ...pub, ed25519: stranger.ed25519 }),
            ).toBe(false);
            expect(
                verifyWithSuite('ed25519+ml-dsa-65', MESSAGE, good, { ...pub, 'ml-dsa-65': stranger['ml-dsa-65'] }),
            ).toBe(false);
        });

        it('accepts the untouched signature', () => {
            expect(verifyWithSuite('ed25519+ml-dsa-65', MESSAGE, good, pub)).toBe(true);
        });
    });

    it('uses a key only as its own algorithm, private to sign and public to verify', () => {
        const { priv, pub } = keyPairs();
        // An ML-DSA key in the Ed25519 position, and the reverse.
        expect(() => signWithSuite('ed25519', MESSAGE, { ed25519: priv['ml-dsa-65'] })).toThrow(/private ed25519/);
        expect(() => signWithSuite('ml-dsa-65', MESSAGE, { 'ml-dsa-65': priv.ed25519 })).toThrow(/private ml-dsa-65/);
        // A public key cannot sign; a missing key cannot either.
        expect(() => signWithSuite('ed25519', MESSAGE, { ed25519: pub.ed25519 })).toThrow();
        expect(() => signWithSuite('ed25519+ml-dsa-65', MESSAGE, { ed25519: priv.ed25519 })).toThrow(
            /private ml-dsa-65/,
        );
        // Verification with a private key, a missing key or a swapped key is false, never a throw.
        const sig = signWithSuite('ed25519', MESSAGE, priv);
        expect(verifyWithSuite('ed25519', MESSAGE, sig, { ed25519: priv.ed25519 })).toBe(false);
        expect(verifyWithSuite('ed25519', MESSAGE, sig, {})).toBe(false);
        expect(verifyWithSuite('ed25519', MESSAGE, sig, { ed25519: pub['ml-dsa-65'] })).toBe(false);
    });
});

describe('the hex spelling', () => {
    const { priv, pub } = keyPairs();

    it.each(SIGNATURE_SUITES)('round-trips under %s as lowercase hex of the exact length', (suite: SignatureSuite) => {
        const hex = signHexWithSuite(suite, MESSAGE, priv);
        expect(hex).toMatch(/^[0-9a-f]+$/);
        expect(hex.length).toBe(suiteSignatureBytes(suite) * 2);
        expect(verifyHexWithSuite(suite, MESSAGE, hex, pub)).toBe(true);
    });

    it('refuses anything but lowercase hex of the required length', () => {
        const hex = signHexWithSuite('ed25519', MESSAGE, priv);
        expect(verifyHexWithSuite('ed25519', MESSAGE, hex.toUpperCase(), pub)).toBe(false);
        expect(verifyHexWithSuite('ed25519', MESSAGE, `${hex}00`, pub)).toBe(false);
        expect(verifyHexWithSuite('ed25519', MESSAGE, ` ${hex.slice(1)}`, pub)).toBe(false);
        expect(verifyHexWithSuite('ed25519', MESSAGE, null, pub)).toBe(false);
        expect(verifyHexWithSuite('ed25519', MESSAGE, 42, pub)).toBe(false);
        expect(verifyHexWithSuite('ed25519+ml-dsa-65', MESSAGE, hex, pub)).toBe(false);
    });
});
