/**
 * WHICH SUITE AN A2A KEY REQUIRES (post-quantum step 5, #6090).
 *
 * An A2A signing key — a workspace's own, a peer's registered key, or the key a
 * stored receipt names — is its Ed25519 half, whose SPKI hash is the key's
 * fingerprint and identity, and, from step 6 (#6091), may also hold an
 * ML-DSA-65 half. This module is the one place that turns such a key into the
 * public keys a verifier takes AND the suite it must require:
 *
 *   - no ML-DSA half: `ed25519`, as every A2A signature was before;
 *   - an ML-DSA half: `ed25519+ml-dsa-65`, and nothing weaker.
 *
 * The second line is the downgrade rule ("a hybrid key never accepts an
 * Ed25519-only signature", docs/post-quantum-cryptography-design.md). Every
 * A2A verifier asks `a2aVerificationKeys`, so none can take the suite from the
 * signed thing, and none can forget the half.
 *
 * A plain string is an Ed25519-only key, the form every caller passed before
 * step 5 (the same convention as the scanner contract's `TrustedSignerKey`).
 * Server only: keys are parsed with Node's `crypto`.
 */
import type { KeyObject } from 'node:crypto';

import { mlDsa65PublicKeyFromHex } from '@/lib/agentic/harness-contract';
import { ed25519PublicKeyFromMaterial } from '@/lib/mcp/receipt-verification';
import type { SignatureSuite, SuiteKeys } from '@/lib/security/signature-suite';

/** A key as a row stores it: the Ed25519 half, and the ML-DSA-65 half when there is one. */
export interface A2aKeyHalves {
    readonly publicKey: string;
    readonly publicKeyMlDsa: string | null;
}

/** What a verifier is handed: a bare Ed25519 key, or both halves. */
export type A2aTrustedKey = string | A2aKeyHalves;

export type A2aSuite = Extract<SignatureSuite, 'ed25519' | 'ed25519+ml-dsa-65'>;

export interface A2aVerificationKeys {
    readonly suite: A2aSuite;
    /** The public keys `verifyWithSuite` takes, one per algorithm of `suite`. */
    readonly keys: SuiteKeys;
}

export function halvesOf(key: A2aTrustedKey): A2aKeyHalves {
    return typeof key === 'string' ? { publicKey: key, publicKeyMlDsa: null } : key;
}

/**
 * The public keys and the suite a signature by `key` must be checked under, or
 * `null` when either half is not a key. An ML-DSA half that does not parse is
 * `null`, never "Ed25519 only": a damaged half must not turn a hybrid key back
 * into the weaker one.
 */
export function a2aVerificationKeys(key: A2aTrustedKey): A2aVerificationKeys | null {
    const { publicKey, publicKeyMlDsa } = halvesOf(key);
    const ed25519 = ed25519PublicKeyFromMaterial(publicKey);
    if (!ed25519) return null;
    if (publicKeyMlDsa === null) return { suite: 'ed25519', keys: { ed25519 } };
    const mlDsa65 = mlDsa65PublicKeyFromHex(publicKeyMlDsa);
    if (!mlDsa65) return null;
    return { suite: 'ed25519+ml-dsa-65', keys: { ed25519, 'ml-dsa-65': mlDsa65 } };
}

/** The suite a key requires, by its halves alone (no parsing). */
export function a2aSuiteOf(key: A2aTrustedKey): A2aSuite {
    return halvesOf(key).publicKeyMlDsa === null ? 'ed25519' : 'ed25519+ml-dsa-65';
}

/** How a person reads the suite on a page. Nothing old is relabelled: an Ed25519 receipt says so. */
export const A2A_SUITE_LABEL: Readonly<Record<A2aSuite, string>> = {
    ed25519: 'Ed25519',
    'ed25519+ml-dsa-65': 'Ed25519 + ML-DSA-65',
};

/** The ML-DSA-65 half of a key that signs (#6091): its private key and raw public half, hex. */
export interface A2aMlDsaSigningHalf {
    readonly privateKey: KeyObject;
    readonly publicKeyHex: string;
}

/**
 * A workspace key that can sign: the Ed25519 private half, its public half and
 * fingerprint, and the ML-DSA-65 half once the key holds one (#6091).
 */
export interface A2aSigningKeyPair {
    readonly privateKey: KeyObject;
    readonly publicKeyHex: string;
    readonly fingerprint: string;
    readonly mlDsa: A2aMlDsaSigningHalf | null;
}

/**
 * The suite a SIGNING key signs with (#6091): the hybrid once it holds an
 * ML-DSA half, because every verifier holding that half requires both.
 */
export function a2aSigningSuiteOf(key: { readonly mlDsa?: unknown }): A2aSuite {
    return key.mlDsa ? 'ed25519+ml-dsa-65' : 'ed25519';
}
