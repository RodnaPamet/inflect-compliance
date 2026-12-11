/**
 * The key an automation rule stores to start an agent's profile (langflow 5.3,
 * owner decision 2026-12-11): it follows the version in force.
 */
import {
    followingRuleTarget,
    isProfileFollowKey,
    profileFollowKey,
    profileIdOfRuleTarget,
} from '@/lib/agentic/profile-rule-target';
import { isProfileRunKey, parseProfileRunKey, profileRunKey } from '@/lib/agentic/agent-profile';

describe('a rule follows its profile\'s version in force', () => {
    it('the follow key names the profile and no version', () => {
        expect(profileFollowKey('cmabc123')).toBe('agent-profile:cmabc123');
        expect(isProfileFollowKey('agent-profile:cmabc123')).toBe(true);
        expect(isProfileFollowKey(profileRunKey('cmabc123', 3))).toBe(false);
    });

    it('is a profile key to the run resolver, which refuses it as a RUN key: only the dispatcher turns it into one', () => {
        expect(isProfileRunKey(profileFollowKey('cmabc123'))).toBe(true);
        expect(parseProfileRunKey(profileFollowKey('cmabc123'))).toBeNull();
    });

    it('reads the profile from the follow key and from a versioned key saved before 5.3', () => {
        expect(profileIdOfRuleTarget('agent-profile:cmabc123')).toBe('cmabc123');
        expect(profileIdOfRuleTarget(profileRunKey('cmabc123', 7))).toBe('cmabc123');
    });

    it('never reads a Test-run key, a registered workflow or a malformed key as a rule target', () => {
        expect(profileIdOfRuleTarget(profileRunKey('cmabc123', 2, { testRun: true }))).toBeNull();
        expect(profileIdOfRuleTarget('diagnostic')).toBeNull();
        expect(profileIdOfRuleTarget('agent-profile:Bad_Id')).toBeNull();
        expect(profileIdOfRuleTarget('agent-profile:cmabc123@v0')).toBeNull();
    });

    it('the builder stores a profile target as its follow key and leaves anything else alone', () => {
        expect(followingRuleTarget(profileRunKey('cmabc123', 4))).toBe('agent-profile:cmabc123');
        expect(followingRuleTarget('agent-profile:cmabc123')).toBe('agent-profile:cmabc123');
        expect(followingRuleTarget('diagnostic')).toBe('diagnostic');
        expect(followingRuleTarget(profileRunKey('cmabc123', 2, { testRun: true }))).toBe('agent-profile:cmabc123@v2:test-run');
    });
});
