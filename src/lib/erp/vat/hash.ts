/** Hashes for the VAT packages (Inflect Business P17): one canonical form, so the same content always has one hash. */
import { createHash } from 'node:crypto';
import { canonicalJson } from '@/lib/canonical-json';
import type { ErpTaxRuleset } from './ruleset';

export function sha256Hex(value: Uint8Array | string): string {
    return createHash('sha256').update(value).digest('hex');
}

/** SHA-256 of a value's canonical JSON. */
export function contentHashOf(value: unknown): string {
    return sha256Hex(canonicalJson(value));
}

/** The hash a reviewer signs and a package records. */
export function rulesetHash(ruleset: ErpTaxRuleset): string {
    return contentHashOf(ruleset);
}
