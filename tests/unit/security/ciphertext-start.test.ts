/** What a screen must not show, against what people type. */
import { randomBytes } from 'crypto';
import { startsWithCiphertext } from '@/lib/security/ciphertext-start';
import { encryptField, encryptWithKey } from '@/lib/security/encryption';

const KEY = randomBytes(32);

// Every length the base64 padding can take, from no text at all.
test.each([0, 1, 2, 3, 4, 5])('knows what both encrypt functions write for %d characters', (length) => {
    const text = 'x'.repeat(length);
    expect([startsWithCiphertext(encryptField(text)), startsWithCiphertext(encryptWithKey(KEY, text))]).toEqual([true, true]);
});

test('still knows a ciphertext that has text after it or was cut short', () => {
    const whole = encryptWithKey(KEY, 'a sentence long enough to cut');
    expect([startsWithCiphertext(`${whole} please`), startsWithCiphertext(whole.slice(0, -5))]).toEqual([true, true]);
});

test.each(['v2: rollout plan', 'v1:draft', 'v2:', `v2: ${'A'.repeat(60)}`, `v3:${'A'.repeat(60)}`, ''])(
    'leaves typed text alone: %j',
    (text) => expect(startsWithCiphertext(text)).toBe(false),
);
