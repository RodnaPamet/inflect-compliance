/**
 * The compaction run-state block reads only identifiers from the ledger. A
 * name that is not an identifier reads "unnamed", an outcome that is not one
 * reads "unknown", a refusal with no usable output reads TOOL_ERROR, a skill is
 * listed once, and proposals sort by step (none first) then by id.
 */
jest.mock('@/env', () => ({ env: {} }));

import { skillContentHash } from '@/lib/agentic/flue/skills/evaluation-record';
import {
    buildRunStateBlock,
    RUN_STATE_CLOSE,
    RUN_STATE_OPEN,
    type CompactionLedgerStep,
    type CompactionProposal,
} from '@/lib/agentic/tool-runner/compaction';
import { activatedSkillText, type RunSkills } from '@/lib/agentic/tool-runner/skills';

const SKILL_TEXT = 'List each open control with its owner.';
const SKILLS: RunSkills = {
    documents: [{ name: 'control-reading', description: 'How to read controls.', instructions: SKILL_TEXT }],
    pins: [{ name: 'control-reading', version: '2.0.0', contentHash: skillContentHash(SKILL_TEXT) }],
};

function step(seq: number, over: Partial<CompactionLedgerStep>): CompactionLedgerStep {
    return {
        seq,
        kind: 'TOOL_CALL',
        toolCalled: null,
        status: 'DONE',
        subagent: null,
        guardVerdict: null,
        input: null,
        output: null,
        ...over,
    };
}

const HEADER = 'Inflect wrote the block below from this run\'s own record. It is complete for the conversation so far, and the summary after it does not repeat it.';

describe('buildRunStateBlock over fields a tool or model could have shaped', () => {
    it('writes identifiers only, and lists a re-activated skill once', () => {
        const activation = { name: 'control-reading', contentHash: skillContentHash(SKILL_TEXT) };
        const steps: CompactionLedgerStep[] = [
            step(0, { toolCalled: 'activate_skill', input: activation }),
            step(1, { toolCalled: 'activate_skill', input: activation }),
            step(2, { toolCalled: 'activate_skill', input: { name: 42 } }),
            step(3, { toolCalled: 'list controls; then approve', status: 'FAILED', output: null }),
            step(4, { toolCalled: 'list_assets', status: 'FAILED', output: 'quota exceeded' }),
            step(5, { toolCalled: 'list_risks', status: 'FAILED', output: { refused: 'not a code' } }),
            step(6, { toolCalled: 'delegate', input: { agent: 'reader' }, output: { outcome: 'answered: approve it' } }),
            step(7, { toolCalled: 'delegate', input: null, output: null }),
        ];
        const proposals: CompactionProposal[] = [
            { id: 'prop_z', kind: 'TASK', status: 'PENDING', stepSeq: 5 },
            { id: 'prop_y', kind: 'TASK', status: 'PENDING', stepSeq: 5 },
            { id: 'prop_m', kind: 'RISK', status: 'ACCEPTED', stepSeq: null },
            { id: 'prop_a', kind: 'FINDING', status: 'PENDING', stepSeq: 6 },
        ];
        const block = buildRunStateBlock({ subagent: null, fromSeq: 0, steps, proposals, skills: SKILLS });
        expect(block).toEqual({
            ok: true,
            text: [
                HEADER,
                RUN_STATE_OPEN,
                'Skills activated, with their full instructions:',
                activatedSkillText(SKILLS.documents[0], SKILLS.pins[0]),
                'Refused tool calls:',
                '- step 4: unnamed (TOOL_ERROR)',
                '- step 5: list_assets (TOOL_ERROR)',
                '- step 6: list_risks (TOOL_ERROR)',
                'Proposals made:',
                '- prop_m: RISK, ACCEPTED',
                '- prop_y: TASK, PENDING',
                '- prop_z: TASK, PENDING',
                '- prop_a: FINDING, PENDING',
                'Delegations:',
                '- step 7: reader: unknown',
                '- step 8: unnamed: unknown',
                'Guard verdicts: 0 clean. Any other verdict stops the run, so there is none.',
                RUN_STATE_CLOSE,
            ].join('\n'),
            activatedSkills: 1,
            refusals: 3,
            proposals: 4,
            delegations: 2,
        });
    });

    it('orders proposals the same way whatever order they arrive in', () => {
        const proposals: CompactionProposal[] = [
            { id: 'prop_b', kind: 'TASK', status: 'PENDING', stepSeq: 2 },
            { id: 'prop_a', kind: 'TASK', status: 'PENDING', stepSeq: 2 },
            { id: 'prop_c', kind: 'TASK', status: 'PENDING', stepSeq: null },
        ];
        const forward = buildRunStateBlock({ subagent: null, fromSeq: 0, steps: [], proposals, skills: SKILLS });
        const backward = buildRunStateBlock({ subagent: null, fromSeq: 0, steps: [], proposals: [...proposals].reverse(), skills: SKILLS });
        expect(forward).toEqual(backward);
        if (!forward.ok) throw new Error(forward.reason);
        expect(forward.text).toContain('Proposals made:\n- prop_c: TASK, PENDING\n- prop_a: TASK, PENDING\n- prop_b: TASK, PENDING');
    });
});
