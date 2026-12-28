/**
 * Microsoft Agent 365, Step 5b3: which Work IQ tools are reads, and which runs
 * may claim a member's sign-in. Two owner decisions of 2026-12-13, each held
 * here by its truth table.
 */
import {
    WORK_IQ_NOTHING_TO_READ_TOOLS,
    WORK_IQ_READ_TOOLS,
    WORK_IQ_WRITE_TOOLS,
    workIqNothingToReadPriorState,
    workIqToolIsOffered,
    workIqToolIsRead,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-server';
import { runMayClaimWorkIq } from '@/app-layer/usecases/agent-365-work-iq';

describe('a Work IQ tool is a read only on Inflect\'s list, and the server may only narrow it', () => {
    it('lists exactly the eight reads of Microsoft\'s tool reference', () => {
        expect([...WORK_IQ_READ_TOOLS].sort()).toEqual(
            ['ask', 'call_function', 'fetch', 'fetch_blob', 'get_schema', 'list_agents', 'retrieve', 'search_paths'],
        );
    });

    it.each(['ask', 'fetch', 'search_paths'])('%s is a read with no annotations at all', (name) => {
        expect(workIqToolIsRead(name)).toBe(true);
        expect(workIqToolIsRead(name, {})).toBe(true);
    });

    it('lets the server narrow a listed read with readOnlyHint: false', () => {
        expect(workIqToolIsRead('ask', { readOnlyHint: false })).toBe(false);
    });

    it.each(['create_entity', 'update_entity', 'delete_entity', 'do_action', 'a_tool_microsoft_adds_later'])(
        '%s is a write whatever the server declares',
        (name) => {
            expect(workIqToolIsRead(name, { readOnlyHint: true })).toBe(false);
            expect(workIqToolIsRead(name)).toBe(false);
        },
    );

    it('compares names exactly', () => {
        expect(workIqToolIsRead('Ask')).toBe(false);
        expect(workIqToolIsRead(' ask')).toBe(false);
    });
});

describe('Work IQ writes are the four Inflect lists, and only two of them have nothing to read (Step 5b4)', () => {
    it('lists exactly the four writes of Microsoft\'s tool reference, none of them a read', () => {
        expect([...WORK_IQ_WRITE_TOOLS].sort()).toEqual(['create_entity', 'delete_entity', 'do_action', 'update_entity']);
        for (const name of WORK_IQ_WRITE_TOOLS) expect(WORK_IQ_READ_TOOLS.has(name)).toBe(false);
    });

    it('offers a listed read or a listed write, and withholds anything else', () => {
        expect(workIqToolIsOffered('ask')).toBe(true);
        expect(workIqToolIsOffered('do_action')).toBe(true);
        expect(workIqToolIsOffered('a_tool_microsoft_adds_later')).toBe(false);
        // A read the server narrowed is neither a read nor a listed write.
        expect(workIqToolIsOffered('ask', { readOnlyHint: false })).toBe(false);
    });

    it('records nothing to read for a create or an action, and keeps the rule for an update or a delete', () => {
        expect([...WORK_IQ_NOTHING_TO_READ_TOOLS].sort()).toEqual(['create_entity', 'do_action']);
        expect(workIqNothingToReadPriorState('create_entity')).toEqual({ workIq: 'NOTHING_TO_READ', reason: 'CREATES' });
        expect(workIqNothingToReadPriorState('do_action')).toEqual({ workIq: 'NOTHING_TO_READ', reason: 'ACTS' });
        expect(workIqNothingToReadPriorState('update_entity')).toBeNull();
        expect(workIqNothingToReadPriorState('delete_entity')).toBeNull();
    });
});

describe('only a run the member starts themselves claims their sign-in', () => {
    const person = { agentId: 'agt_1' };

    it('admits a person starting the agent\'s run by hand, an Ask or a Test run', () => {
        expect(runMayClaimWorkIq(person, {})).toBe(true);
        expect(runMayClaimWorkIq({ ...person, actorType: 'USER' }, { profileTrigger: 'ASK' })).toBe(true);
        expect(runMayClaimWorkIq(person, { profileTrigger: 'TEST_RUN' })).toBe(true);
    });

    it.each([
        ['no agent', {}, {}],
        ['an API key', { ...person, apiKeyId: 'key_1' }, {}],
        ['a job', { ...person, actorType: 'JOB' as const }, {}],
        ['a system actor', { ...person, actorType: 'SYSTEM' as const }, {}],
        ['an A2A peer', { ...person, a2aInbound: { kind: 'PEER', peerId: 'p', messageId: 'm' } as never }, {}],
        ['an automation rule', person, { profileTrigger: 'AUTOMATION' }],
        ['a module that asked for the run', person, { profileTrigger: 'DELEGATION' }],
        ['a run an automation execution caused', person, { parentExecutionId: 'exe_1' }],
    ])('refuses %s', (_label, ctx, start) => {
        expect(runMayClaimWorkIq(ctx, start)).toBe(false);
    });
});
