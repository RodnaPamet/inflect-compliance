/**
 * The two halves of a report-signing key (post-quantum step 4, #6089).
 *
 * A scanner or prober key is its Ed25519 half — the half its fingerprint is
 * taken from, so its identity never moves — and, from scanent 0.20.0, may also
 * have an ML-DSA-65 half (`publicKeyMlDsa` on `AgentHarnessScannerKey` and
 * `AgentProberKey`). With both halves, the contract's verifier accepts only a
 * report signed with both, and refuses one signed with the Ed25519 half alone
 * (`DOWNGRADED_SIGNATURE`). That is why a half is added once and never removed
 * or replaced (the trigger `signer_key_ml_dsa_half_one_way`).
 *
 * Server only: it parses the key with Node's `crypto`, through the contract.
 * The pages read the plain `mlDsa` flag from their read models.
 */
import { createHash } from 'crypto';
import { z } from 'zod';

import {
    ML_DSA_65_PUBLIC_KEY_BYTES,
    mlDsa65PublicKeyFromHex,
    rawPublicKeyHexOf,
    type TrustedSignerKey,
} from '@/lib/agentic/harness-contract';

/** The stored form: the raw public key, lowercase hex. The column's CHECK holds the same length. */
export const ML_DSA_65_PUBLIC_KEY_HEX_CHARS = ML_DSA_65_PUBLIC_KEY_BYTES * 2;

/**
 * The longest input a form or the API accepts for the half: the hex itself
 * plus room for the line breaks a terminal or an editor puts in a pasted value.
 * Whitespace is removed before anything else is asked.
 */
export const ML_DSA_65_PUBLIC_KEY_INPUT_MAX_CHARS = 4200;

/**
 * The ML-DSA-65 half as it is stored, or null when the text is not a raw
 * ML-DSA-65 public key in hex. Whitespace anywhere is ignored and case is
 * folded, so one key has one stored spelling; the key is then parsed. Any
 * 1,952 bytes decode as an ML-DSA-65 public key, so this proves the shape, not
 * that the half is the scanner's: a report it verifies is what proves that,
 * and the register's dialog says to add the half the key file already holds.
 */
export function normaliseMlDsaPublicKey(text: string): string | null {
    const compact = text.replace(/\s+/g, '').toLowerCase();
    if (compact.length !== ML_DSA_65_PUBLIC_KEY_HEX_CHARS || !/^[0-9a-f]+$/.test(compact)) return null;
    const key = mlDsa65PublicKeyFromHex(compact);
    return key ? rawPublicKeyHexOf(key) : null;
}

/** The key as the contract's verifiers take it: the Ed25519 half alone, or both halves. */
export function trustedSignerKeyOf(row: { readonly publicKey: string; readonly publicKeyMlDsa: string | null }): TrustedSignerKey {
    return row.publicKeyMlDsa ? { ed25519: row.publicKey, mlDsa65: row.publicKeyMlDsa } : row.publicKey;
}

/**
 * A short reference to the ML-DSA-65 half for an audit row: the SHA-256 of its
 * raw bytes, hex. The half itself is 3,904 characters and is never written to
 * the trail; this names which half was added.
 */
export function mlDsaHalfFingerprint(storedHex: string): string {
    return createHash('sha256').update(Buffer.from(storedHex, 'hex')).digest('hex');
}

/** The body of the add-a-half request, for both registers. */
export const AddSignerKeyMlDsaHalfSchema = z
    .object({ publicKeyMlDsa: z.string().min(1).max(ML_DSA_65_PUBLIC_KEY_INPUT_MAX_CHARS) })
    .strict();

export const NOT_AN_ML_DSA_KEY_MESSAGE = 'publicKeyMlDsa is not an ML-DSA-65 public key (raw 1,952 bytes, hex)';
export const HALF_FIXED_MESSAGE = 'This key already has an ML-DSA-65 half; it is never replaced or removed';
export const HALF_ON_REVOKED_MESSAGE = 'A revoked key is not given an ML-DSA-65 half';

/** The prefixes `signer_key_ml_dsa_half_one_way()` raises with. */
export const ML_DSA_HALF_FIXED = 'SIGNER_KEY_ML_DSA_HALF_FIXED';
export const ML_DSA_HALF_ON_REVOKED = 'SIGNER_KEY_ML_DSA_HALF_ON_REVOKED';

/** Which of the one-way trigger's refusals an error is, if either. */
export function mlDsaHalfDbRefusal(err: unknown): 'FIXED' | 'ON_REVOKED' | null {
    if (!(err instanceof Error)) return null;
    if (err.message.includes(`${ML_DSA_HALF_FIXED}:`)) return 'FIXED';
    if (err.message.includes(`${ML_DSA_HALF_ON_REVOKED}:`)) return 'ON_REVOKED';
    return null;
}
