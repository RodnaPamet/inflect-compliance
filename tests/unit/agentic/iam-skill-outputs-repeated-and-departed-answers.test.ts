/**
 * Answers the IAM skills' parsers must refuse or accept at the edges: a
 * criterion answered twice, a departure stated for a signal naming nobody, a
 * departed person named more weakly than the suggested owner, and a "tie"
 * whose every person has left.
 */
import { parseHarnessAssessment, parseOwnershipAttribution } from '@/lib/agentic/iam-skill-outputs';
import { ALL_HARNESS_CRITERIA } from '@/lib/agentic/harness-ladder';

const AGENT = 'da_01JPETAR';

describe('parseHarnessAssessment', () => {
    it('refuses a criterion answered twice', () => {
        const [criterion] = ALL_HARNESS_CRITERIA;
        const verdict = { criterion, met: true, evidence: `inflect-register:RegisteredAgent/agt_1#${criterion}` };
        const parsed = parseHarnessAssessment({ discoveredAgentId: AGENT, verdicts: [verdict, verdict] }, [criterion]);
        expect(parsed.ok).toBe(false);
        expect(parsed.ok === false && parsed.issues).toEqual([`${criterion}: answered more than once`]);
    });
});

describe('parseOwnershipAttribution', () => {
    it('refuses a signal that names nobody but says whether they are active', () => {
        const parsed = parseOwnershipAttribution({
            discoveredAgentId: AGENT,
            status: 'UNMATCHED',
            reason: 'NO_OWNER_SIGNAL',
            signals: [{ kind: 'NAMING_PATTERN', evidence: 'entra-sp:servicePrincipals/1#name', personRef: null, personActive: true }],
        });
        expect(parsed.ok).toBe(false);
        expect(parsed.ok === false && parsed.issues.join('\n')).toContain('only a signal that names a person');
    });

    it('accepts a suggestion beside a departed person named by a weaker signal', () => {
        const parsed = parseOwnershipAttribution({
            discoveredAgentId: AGENT,
            status: 'SUGGESTED',
            proposedOwnerRef: 'user-maria',
            grade: 'STRONG',
            signals: [
                { kind: 'IDENTITY_OWNER', evidence: 'entra-sp:servicePrincipals/1#owners', personRef: 'user-maria', personActive: true },
                { kind: 'DEPLOYMENT_OWNER', evidence: 'k8s:deployments/agent#owner', personRef: 'user-georgi', personActive: false },
            ],
        });
        expect(parsed.ok).toBe(true);
    });

    it('refuses a tie in which everybody named has left, without calling anyone the tie', () => {
        const parsed = parseOwnershipAttribution({
            discoveredAgentId: AGENT,
            status: 'AMBIGUOUS',
            signals: [
                { kind: 'IDENTITY_OWNER', evidence: 'entra-sp:servicePrincipals/1#owners', personRef: 'user-elena', personActive: false },
                { kind: 'IDENTITY_OWNER', evidence: 'entra-sp:servicePrincipals/1#owners', personRef: 'user-georgi', personActive: false },
            ],
        });
        expect(parsed.ok).toBe(false);
        expect(parsed.ok === false && parsed.issues).toEqual([
            'a tie needs at least two people who have not left: a person whose membership is not active is an orphan, UNMATCHED',
        ]);
    });
});
