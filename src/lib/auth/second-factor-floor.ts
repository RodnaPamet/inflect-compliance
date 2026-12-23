/**
 * Every sign-in owes a second factor, whatever its workspace chose
 * (owner decision, 2026-12-22: "enforce 2MFA for all users", every sign-in
 * method included: password, Google, Microsoft and single sign-on).
 *
 * A workspace's MFA policy defaults to DISABLED, so until this rule most
 * people signed in on one factor. The rule is a floor under the policies: a
 * session must pass one MFA challenge before it reaches anything, in its
 * PRIMARY workspace, the one whose flag (`mfaPending`) already holds the whole
 * session. Other workspaces go on asking by their own policy. Asking in every
 * workspace instead would make a person set up one authenticator per workspace,
 * because enrolment is per workspace, for no stronger a sign-in.
 *
 * This module is the ONE reader of `MFA_REQUIRED_FOR_EVERYONE`:
 *
 *   - unset (production): the rule is on;
 *   - `0`: off, each workspace's own policy decides, as before the rule. It is
 *     the way back, and the emergency door for a sole Owner who lost their
 *     authenticator;
 *   - `1`: on, also under `AUTH_TEST_MODE=1`.
 *
 * The test harnesses (`AUTH_TEST_MODE=1`, which a production boot refuses)
 * sign seeded people in without an authenticator, so there unset reads as off.
 */
import { env } from '@/env';

export function everySignInOwesACode(): boolean {
    if (env.MFA_REQUIRED_FOR_EVERYONE === '0') return false;
    if (env.MFA_REQUIRED_FOR_EVERYONE === '1') return true;
    return env.AUTH_TEST_MODE !== '1';
}
