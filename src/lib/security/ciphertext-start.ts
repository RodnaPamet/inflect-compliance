/**
 * Whether a string starts with one of our stored ciphertexts, so that a
 * screen does not show it to a person as a name or an address.
 *
 * A stored field is `v1:` or `v2:` and then base64 of an IV, the ciphertext and
 * a tag, never fewer than 28 bytes: 38 characters and two of padding. The
 * prefix alone says nothing, because people type "v2: rollout plan".
 *
 * Whatever follows the start does not matter: a ciphertext with a word after it,
 * or cut short, is still not something to read. Code that has to open a value asks
 * `isSealedEnvelope` in `encryption.ts`, which wants the whole shape.
 *
 * No imports, so a client component can hold it.
 */
const CIPHERTEXT_START = /^v[12]:[A-Za-z0-9+/]{38}/;

export function startsWithCiphertext(value: string): boolean {
    return CIPHERTEXT_START.test(value);
}
