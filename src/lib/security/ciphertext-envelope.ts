/**
 * How stored ciphertext is told apart from text a person typed.
 *
 * `encryptField` writes `v1:` and `encryptWithKey` writes `v2:`, each followed
 * by the base64 of a 12-byte IV, the ciphertext and a 16-byte tag. The prefix
 * alone does not mean ciphertext: "v2: rollout plan" is something people type.
 * Asking only for the prefix stored that text unencrypted and then failed
 * every read of it, so the check is for the whole shape.
 *
 * The shape is NOT proof. Somebody can type 40 base64 characters after a
 * prefix, and only a key can refuse that. A caller about to store a value
 * unencrypted because it "already is" ciphertext must decrypt it first, as the
 * write path in `db/encryption-middleware.ts` does.
 *
 * A leaf module with no imports, so a client component can hold it.
 */

/**
 * The fewest base64 characters an envelope can carry: 28 bytes (IV and tag
 * around no ciphertext at all) are 38 characters and two of padding.
 *
 * The total length is deliberately not required to be a multiple of four. A
 * stored value cut short is still ciphertext, and has to fail as ciphertext
 * rather than be shown as text.
 */
const ENVELOPE = /^(v[12]):[A-Za-z0-9+/]{38,}={0,2}$/;

/** The same start, whatever follows it. */
const ENVELOPE_START = /^v[12]:[A-Za-z0-9+/]{38,}/;

/**
 * The shape as a Postgres regular expression, for a statement that selects
 * values which are NOT ciphertext (`column !~ '…'`). It holds no quote and no
 * character that needs escaping inside a single-quoted literal.
 */
export const CIPHERTEXT_ENVELOPE_SQL_REGEX = ENVELOPE.source;

/**
 * Whether a whole string has the shape of an encrypted field, under either
 * key: `v1` (the global key) or `v2` (a tenant's).
 */
export function isEncryptedValue(value: string | null | undefined): boolean {
    return typeof value === 'string' && ENVELOPE.test(value);
}

/**
 * The envelope version of a ciphertext, or null for anything that does not
 * have its shape. The encryption middleware picks the key by it.
 */
export function getCiphertextVersion(
    value: string | null | undefined,
): 'v1' | 'v2' | null {
    if (typeof value !== 'string') return null;
    const version = ENVELOPE.exec(value)?.[1];
    return version === 'v1' || version === 'v2' ? version : null;
}

/**
 * Whether a string STARTS with ciphertext, even if other text follows. For a
 * scan of data leaving the product, where a ciphertext with a word appended is
 * still a ciphertext.
 */
export function startsWithCiphertext(value: string): boolean {
    return ENVELOPE_START.test(value);
}
