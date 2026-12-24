/** When the rule that every sign-in owes a code is on (`second-factor-floor.ts`). */
const env: Record<string, string | undefined> = {};
jest.mock('@/env', () => ({ env }));

import { everySignInOwesACode } from '@/lib/auth/second-factor-floor';

it.each([
    // [MFA_REQUIRED_FOR_EVERYONE, AUTH_TEST_MODE, on]
    [undefined, undefined, true],
    [undefined, '0', true],
    [undefined, '1', false],
    ['1', '1', true],
    ['0', undefined, false],
    ['0', '1', false],
])('switch %s, test mode %s: %s', (floor, testMode, on) => {
    env.MFA_REQUIRED_FOR_EVERYONE = floor;
    env.AUTH_TEST_MODE = testMode;
    expect(everySignInOwesACode()).toBe(on);
});
