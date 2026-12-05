/**
 * ONE SIGNATURE MODULE (#6088, post-quantum step 3).
 *
 * Every signature Inflect makes or checks with a key of its own goes through
 * here, so a new algorithm is added once rather than at each signing site,
 * each with its own size checks. A suite names its algorithms:
 *
 *   - `ed25519`             Ed25519 alone (64-byte signature);
 *   - `ml-dsa-65`           ML-DSA-65 alone (FIPS 204, 3,309-byte signature);
 *   - `ed25519+ml-dsa-65`   the hybrid: both signatures over the SAME message,
 *                           Ed25519's first, and it verifies only when both do.
 *
 * Rules (docs/post-quantum-cryptography-design.md, "Rules every step obeys"):
 *
 *   - **The verifier names the suite it requires.** Nothing here reads a suite
 *     from the signed thing: a caller that took it from the message would let a
 *     forger choose the weaker algorithm (downgrade). A signature is accepted
 *     only at the exact length of the required suite, so a lone Ed25519
 *     signature never passes a hybrid check.
 *   - **A key is used only as its own algorithm.** Each key must be a KeyObject
 *     of the algorithm the suite puts in that position, private to sign and
 *     public to verify; anything else signs nothing and verifies nothing.
 *   - **No new library.** ML-DSA comes from Node's own `crypto` (24.7 and
 *     later, pinned by #6086).
 *
 * Verification never throws: a malformed key, signature or input is `false`.
 * Signing throws, because a missing or wrong key there is a programming error.
 */
import { sign as nodeSign, verify as nodeVerify, type KeyObject } from 'node:crypto';

/** The algorithms a suite is made of, by Node's `asymmetricKeyType` name. */
export type SignatureAlgorithm = 'ed25519' | 'ml-dsa-65';

export const SIGNATURE_SUITES = ['ed25519', 'ml-dsa-65', 'ed25519+ml-dsa-65'] as const;
export type SignatureSuite = (typeof SIGNATURE_SUITES)[number];

/** Each suite's algorithms, in the order their signatures are concatenated. */
const SUITE_ALGORITHMS: Readonly<Record<SignatureSuite, readonly SignatureAlgorithm[]>> = {
    ed25519: ['ed25519'],
    'ml-dsa-65': ['ml-dsa-65'],
    'ed25519+ml-dsa-65': ['ed25519', 'ml-dsa-65'],
};

/** Signature length per algorithm, in bytes (RFC 8032; FIPS 204 table 2). */
const ALGORITHM_SIGNATURE_BYTES: Readonly<Record<SignatureAlgorithm, number>> = {
    ed25519: 64,
    'ml-dsa-65': 3309,
};

/** The keys a suite needs, one per algorithm. Extra keys are ignored. */
export type SuiteKeys = Readonly<Partial<Record<SignatureAlgorithm, KeyObject>>>;

export function suiteAlgorithms(suite: SignatureSuite): readonly SignatureAlgorithm[] {
    return SUITE_ALGORITHMS[suite];
}

/** The exact length, in bytes, of a signature under `suite`. */
export function suiteSignatureBytes(suite: SignatureSuite): number {
    return SUITE_ALGORITHMS[suite].reduce((n, alg) => n + ALGORITHM_SIGNATURE_BYTES[alg], 0);
}

function keyFor(keys: SuiteKeys, alg: SignatureAlgorithm, type: 'private' | 'public'): KeyObject | null {
    const key = keys[alg];
    if (!key || key.type !== type || key.asymmetricKeyType !== alg) return null;
    return key;
}

/** Sign `message` under `suite`. Throws when a key the suite needs is missing or of the wrong kind. */
export function signWithSuite(suite: SignatureSuite, message: Uint8Array, privateKeys: SuiteKeys): Buffer {
    const parts = SUITE_ALGORITHMS[suite].map((alg) => {
        const key = keyFor(privateKeys, alg, 'private');
        if (!key) throw new Error(`Signing under ${suite} needs a private ${alg} key`);
        const part = nodeSign(null, message, key);
        if (part.length !== ALGORITHM_SIGNATURE_BYTES[alg]) {
            throw new Error(`An ${alg} signature was ${part.length} bytes, not ${ALGORITHM_SIGNATURE_BYTES[alg]}`);
        }
        return part;
    });
    return Buffer.concat(parts);
}

/**
 * Verify `signature` over `message` under the suite the CALLER requires. True
 * only when the signature has that suite's exact length and every part of it
 * verifies under its own algorithm's public key.
 */
export function verifyWithSuite(
    requiredSuite: SignatureSuite,
    message: Uint8Array,
    signature: Uint8Array,
    publicKeys: SuiteKeys,
): boolean {
    if (signature.length !== suiteSignatureBytes(requiredSuite)) return false;
    let offset = 0;
    for (const alg of SUITE_ALGORITHMS[requiredSuite]) {
        const key = keyFor(publicKeys, alg, 'public');
        if (!key) return false;
        const end = offset + ALGORITHM_SIGNATURE_BYTES[alg];
        let ok = false;
        try {
            ok = nodeVerify(null, message, key, signature.subarray(offset, end));
        } catch {
            ok = false;
        }
        if (!ok) return false;
        offset = end;
    }
    return true;
}

/** `signWithSuite`, as lowercase hex: the spelling the A2A formats carry. */
export function signHexWithSuite(suite: SignatureSuite, message: Uint8Array, privateKeys: SuiteKeys): string {
    return signWithSuite(suite, message, privateKeys).toString('hex');
}

/**
 * `verifyWithSuite` over lowercase hex of exactly the suite's length. Anything
 * else — uppercase, whitespace, another length, not a string — is `false`.
 */
export function verifyHexWithSuite(
    requiredSuite: SignatureSuite,
    message: Uint8Array,
    signatureHex: unknown,
    publicKeys: SuiteKeys,
): boolean {
    if (typeof signatureHex !== 'string') return false;
    if (signatureHex.length !== suiteSignatureBytes(requiredSuite) * 2 || !/^[0-9a-f]*$/.test(signatureHex)) {
        return false;
    }
    return verifyWithSuite(requiredSuite, message, Buffer.from(signatureHex, 'hex'), publicKeys);
}
