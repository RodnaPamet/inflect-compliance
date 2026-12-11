/**
 * What an automation rule (`INVOKE_AGENT`) names when it starts an agent's
 * PROFILE (langflow 5.3, owner decision 2026-12-11).
 *
 * A rule FOLLOWS the version in force. It stores `agent-profile:<profileId>`,
 * with no version, and the dispatcher turns that into the run key of the
 * version approved and in force when the rule fires
 * (`profileRunKeyInForce` in `usecases/agent-profile-runs.ts`). The run itself
 * still records the exact version it ran (`agent-profile:<id>@v<n>`), so the
 * worker, the run pages and the pins are unchanged.
 *
 * A rule saved before this stored the versioned key, which stopped running the
 * day a newer version was approved (only the version in force runs) and said so
 * nowhere on the canvas. Such a key follows too: the dispatcher reads only its
 * profile id, and the rule builder shows it as the follow option, so saving the
 * rule rewrites it.
 *
 * A leaf with no imports, so the rule builder (a client component) and the
 * server share one spelling.
 *
 * @module lib/agentic/profile-rule-target
 */

const PREFIX = 'agent-profile:';
const FOLLOW_KEY = /^agent-profile:([a-z0-9]{1,64})$/;
/** A versioned run key that is NOT a Test run's: a Test-run key never targets a rule. */
const VERSIONED_KEY = /^agent-profile:([a-z0-9]{1,64})@v[1-9][0-9]{0,8}$/;

/** The key a rule stores to follow a profile's version in force. */
export function profileFollowKey(profileId: string): string {
    return `${PREFIX}${profileId}`;
}

/** Is this the version-free key a rule stores? */
export function isProfileFollowKey(key: string): boolean {
    return FOLLOW_KEY.test(key);
}

/**
 * The profile a rule's target names, from the follow key or a versioned run
 * key saved before 5.3; null for anything else (a registered workflow, a
 * Test-run key, a malformed profile key), which is left to the run resolver.
 */
export function profileIdOfRuleTarget(key: string): string | null {
    const m = FOLLOW_KEY.exec(key) ?? VERSIONED_KEY.exec(key);
    return m ? m[1] : null;
}

/** A rule target as the builder stores it: a profile target becomes its follow key. */
export function followingRuleTarget(key: string): string {
    const profileId = profileIdOfRuleTarget(key);
    return profileId === null ? key : profileFollowKey(profileId);
}
