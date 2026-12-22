/**
 * What counts as stored ciphertext. The prefix alone never does: people type
 * "v2: rollout plan".
 */
import { randomBytes } from 'crypto';
import {
    CIPHERTEXT_ENVELOPE_SQL_REGEX,
    getCiphertextVersion,
    isEncryptedValue,
    startsWithCiphertext,
} from '@/lib/security/ciphertext-envelope';
import { encryptField, encryptWithKey } from '@/lib/security/encryption';

const KEY = randomBytes(32);
const TYPED = [
    'v2: rollout plan',
    'v1: first draft',
    'v2:',
    'v1:abc',
    'v2:final',
    'v2:\nsecond line',
    `v2: ${'A'.repeat(60)}`,
    `v2:${'A'.repeat(37)}`,
    `v3:${'A'.repeat(60)}`,
    '',
];

describe('the ciphertext envelope', () => {
    // Every length the padding can take, from no text at all.
    test.each(Array.from({ length: 8 }, (_, length) => length))(
        'recognises what both encrypt functions write for %d characters',
        (length) => {
            const v1 = encryptField('x'.repeat(length));
            const v2 = encryptWithKey(KEY, 'x'.repeat(length));
            expect([getCiphertextVersion(v1), getCiphertextVersion(v2)]).toEqual(['v1', 'v2']);
            expect([isEncryptedValue(v1), isEncryptedValue(v2)]).toEqual([true, true]);
            expect([startsWithCiphertext(v1), startsWithCiphertext(v2)]).toEqual([true, true]);
        },
    );

    test.each(TYPED)('leaves typed text alone: %j', (text) => {
        expect(getCiphertextVersion(text)).toBeNull();
        expect(isEncryptedValue(text)).toBe(false);
        expect(startsWithCiphertext(text)).toBe(false);
    });

    test('a ciphertext cut short is still ciphertext, so it fails rather than shows as text', () => {
        const whole = encryptWithKey(KEY, 'a sentence long enough to cut');
        for (const cut of [1, 2, 3, 4, 5]) {
            expect(getCiphertextVersion(whole.slice(0, -cut))).toBe('v2');
        }
    });

    test('a ciphertext with text after it is not one value, but a scan still finds it', () => {
        const followed = `${encryptWithKey(KEY, 'secret')} please`;
        expect(isEncryptedValue(followed)).toBe(false);
        expect(startsWithCiphertext(followed)).toBe(true);
    });

    test('the SQL pattern can sit inside a quoted literal', () => {
        expect(CIPHERTEXT_ENVELOPE_SQL_REGEX).not.toMatch(/['\\]/);
    });

    test('null and undefined are not ciphertext', () => {
        expect([isEncryptedValue(null), isEncryptedValue(undefined)]).toEqual([false, false]);
        expect([getCiphertextVersion(null), getCiphertextVersion(undefined)]).toEqual([null, null]);
    });
});
