/**
 * A profile version's stored sub-agents and run labels, read back strictly
 * (Step 2e of `docs/claude-tool-runner-design.md`, #4594; #5374).
 *
 *   1. The run lists name a profile run by its version, and say when it was
 *      a Test run or a message run; a key that is not a profile run key is
 *      named the way it always was (null here).
 *   2. Every shape a stored list can take that this build did not write is
 *      nothing, never "no sub-agents": a version with sub-agents is never run
 *      as though it had none.
 *   3. The canonical form, and the approver's text, do not depend on the
 *      order the editor sent: sub-agents by name, skills by origin then name.
 */
jest.mock('@/env', () => ({ env: {} }));

import {
    checkProfileSubagents,
    describeSubagentsForReview,
    parseStoredProfileSubagents,
    profileRunKey,
    profileRunLabel,
    serializeProfileSubagents,
    type ProfileSubagent,
} from '@/lib/agentic/agent-profile';

const VERSION = {
    toolNames: ['list_controls', 'list_risks'],
    skillRefs: [
        { origin: 'repository' as const, name: 'nhi-ownership-attribution' },
        { origin: 'tenant' as const, name: 'close-review' },
        { origin: 'repository' as const, name: 'audit-narrative' },
    ],
    maxTurns: 8,
};
const LIMITS = { instructionsMaxChars: 16_000 };

const sub = (over: Partial<ProfileSubagent> = {}): ProfileSubagent => ({
    name: 'risk_reader',
    instructions: 'Read the risks.',
    toolNames: ['list_risks'],
    skillRefs: [],
    maxTurns: 4,
    ...over,
});

/** One stored item, as JSON would carry it, before any rule is applied. */
const item = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    name: 'risk_reader',
    instructions: 'Read the risks.',
    toolNames: ['list_risks'],
    skillRefs: [],
    maxTurns: 4,
    ...over,
});
const stored = (...items: unknown[]): string => JSON.stringify(items);

describe('1. a profile run is named by its version', () => {
    it('names a plain run, a Test run, a message run, a delegation and a question apart, with the version', () => {
        expect(profileRunLabel(profileRunKey('p1', 3))).toEqual({ key: 'runs.profileRun.run', values: { version: 3 } });
        expect(profileRunLabel(profileRunKey('p1', 3, { testRun: true }))).toEqual({
            key: 'runs.profileRun.testRun',
            values: { version: 3 },
        });
        expect(profileRunLabel(profileRunKey('p1', 12, { message: true }))).toEqual({
            key: 'runs.profileRun.message',
            values: { version: 12 },
        });
        expect(profileRunLabel(profileRunKey('p1', 4, { delegation: true }))).toEqual({
            key: 'runs.profileRun.delegation',
            values: { version: 4 },
        });
        expect(profileRunLabel(profileRunKey('p1', 5, { question: true }))).toEqual({
            key: 'runs.profileRun.question',
            values: { version: 5 },
        });
    });

    it('names nothing for a key that is not a well-formed profile run key', () => {
        expect(profileRunLabel('control-test-evidence')).toBeNull();
        expect(profileRunLabel('agent-profile:p1')).toBeNull();
        expect(profileRunLabel('agent-profile:p1@v0')).toBeNull();
        expect(profileRunLabel('agent-profile:p1@v3:replay')).toBeNull();
        expect(profileRunLabel('agent-profile:P1@v3')).toBeNull();
    });

    it('refuses to make a key that is both a Test run and a message run', () => {
        expect(() => profileRunKey('p1', 3, { testRun: true, message: true })).toThrow(
            'A profile run is a Test run, a message run, a delegation run or a question run, only ever one of them.',
        );
    });
});

describe('2. a stored list this build did not write is nothing', () => {
    it('reads back a canonical list of several sub-agents, each with skills', () => {
        const list = checkProfileSubagents(
            [
                sub({ name: 'risk_reader', skillRefs: [VERSION.skillRefs[0]] }),
                sub({ name: 'control_reader', toolNames: ['list_controls'], skillRefs: [VERSION.skillRefs[1], VERSION.skillRefs[2]] }),
            ],
            VERSION,
            LIMITS,
        );
        if (!list.ok) throw new Error(list.reason);
        const json = serializeProfileSubagents(list.subagents)!;
        expect(parseStoredProfileSubagents(json, VERSION)).toEqual(list.subagents);
    });

    it('is not a list, or is an empty one', () => {
        expect(parseStoredProfileSubagents('{"name":"risk_reader"}', VERSION)).toBeNull();
        expect(parseStoredProfileSubagents('"risk_reader"', VERSION)).toBeNull();
        expect(parseStoredProfileSubagents('null', VERSION)).toBeNull();
        expect(parseStoredProfileSubagents('[]', VERSION)).toBeNull();
    });

    it('holds an item that is not an object', () => {
        expect(parseStoredProfileSubagents(stored(null), VERSION)).toBeNull();
        expect(parseStoredProfileSubagents(stored('risk_reader'), VERSION)).toBeNull();
        expect(parseStoredProfileSubagents(stored(7), VERSION)).toBeNull();
        expect(parseStoredProfileSubagents(stored(['risk_reader']), VERSION)).toBeNull();
    });

    it('holds an item with a key missing or one more than the five', () => {
        const { maxTurns: _dropped, ...withoutTurns } = item();
        expect(parseStoredProfileSubagents(stored(withoutTurns), VERSION)).toBeNull();
        expect(parseStoredProfileSubagents(stored(item({ description: 'Reads risks.' })), VERSION)).toBeNull();
    });

    it('holds a field of the wrong type', () => {
        expect(parseStoredProfileSubagents(stored(item({ name: 7 })), VERSION)).toBeNull();
        expect(parseStoredProfileSubagents(stored(item({ instructions: ['Read the risks.'] })), VERSION)).toBeNull();
        expect(parseStoredProfileSubagents(stored(item({ maxTurns: '4' })), VERSION)).toBeNull();
        expect(parseStoredProfileSubagents(stored(item({ toolNames: 'list_risks' })), VERSION)).toBeNull();
        expect(parseStoredProfileSubagents(stored(item({ toolNames: ['list_risks', 3] })), VERSION)).toBeNull();
        expect(parseStoredProfileSubagents(stored(item({ skillRefs: 'repository:audit-narrative' })), VERSION)).toBeNull();
    });

    it('names a skill with no origin it knows, no name, or no reference at all', () => {
        expect(parseStoredProfileSubagents(stored(item({ skillRefs: [null] })), VERSION)).toBeNull();
        expect(
            parseStoredProfileSubagents(stored(item({ skillRefs: [{ origin: 'vendor', name: 'audit-narrative' }] })), VERSION),
        ).toBeNull();
        expect(parseStoredProfileSubagents(stored(item({ skillRefs: [{ origin: 'repository', name: 4 }] })), VERSION)).toBeNull();
        expect(parseStoredProfileSubagents(stored(item({ skillRefs: [{ origin: 'repository' }] })), VERSION)).toBeNull();
    });

    it('breaks a rule the editor would have refused', () => {
        expect(parseStoredProfileSubagents(stored(item({ name: 'Risk Reader' })), VERSION)).toBeNull();
        expect(parseStoredProfileSubagents(stored(item({ toolNames: ['list_assets'] })), VERSION)).toBeNull();
        expect(
            parseStoredProfileSubagents(stored(item({ skillRefs: [{ origin: 'tenant', name: 'audit-narrative' }] })), VERSION),
        ).toBeNull();
    });

    it('is a list this build would have written in another order', () => {
        const byName = stored(item({ name: 'a_reader' }), item({ name: 'b_reader' }));
        expect(parseStoredProfileSubagents(byName, VERSION)).toHaveLength(2);
        expect(parseStoredProfileSubagents(stored(item({ name: 'b_reader' }), item({ name: 'a_reader' })), VERSION)).toBeNull();

        const twoSkills = [
            { origin: 'repository', name: 'audit-narrative' },
            { origin: 'tenant', name: 'close-review' },
        ];
        expect(parseStoredProfileSubagents(stored(item({ skillRefs: twoSkills })), VERSION)).toHaveLength(1);
        expect(parseStoredProfileSubagents(stored(item({ skillRefs: [...twoSkills].reverse() })), VERSION)).toBeNull();
        expect(
            parseStoredProfileSubagents(stored(item({ toolNames: ['list_risks', 'list_controls'] })), VERSION),
        ).toBeNull();
    });
});

describe('3. the canonical order, whatever the editor sent', () => {
    it('sorts each sub-agent\'s skills by origin, then name, and drops a repeated one', () => {
        const editorOrder = sub({
            skillRefs: [
                VERSION.skillRefs[1], // tenant:close-review
                VERSION.skillRefs[0], // repository:nhi-ownership-attribution
                { origin: 'repository', name: ' audit-narrative ' },
                VERSION.skillRefs[0],
            ],
        });
        const checked = checkProfileSubagents([editorOrder], VERSION, LIMITS);
        if (!checked.ok) throw new Error(checked.reason);
        expect(checked.subagents[0].skillRefs).toEqual([
            { origin: 'repository', name: 'audit-narrative' },
            { origin: 'repository', name: 'nhi-ownership-attribution' },
            { origin: 'tenant', name: 'close-review' },
        ]);
    });

    it('stores and checks sub-agents in name order, whichever order they came in', () => {
        const forward = checkProfileSubagents([sub({ name: 'a_reader' }), sub({ name: 'b_reader' }), sub({ name: 'c_reader' })], VERSION, LIMITS);
        const shuffled = checkProfileSubagents([sub({ name: 'c_reader' }), sub({ name: 'a_reader' }), sub({ name: 'b_reader' })], VERSION, LIMITS);
        if (!forward.ok || !shuffled.ok) throw new Error('refused');
        expect(shuffled.subagents.map((s) => s.name)).toEqual(['a_reader', 'b_reader', 'c_reader']);
        expect(serializeProfileSubagents(shuffled.subagents)).toBe(serializeProfileSubagents(forward.subagents));
        expect(serializeProfileSubagents([sub({ name: 'c_reader' }), sub({ name: 'a_reader' })])).toBe(
            serializeProfileSubagents([sub({ name: 'a_reader' }), sub({ name: 'c_reader' })]),
        );
    });

    it('stores each sub-agent\'s keys in a fixed order, whatever order the object carried', () => {
        const json = serializeProfileSubagents([
            { maxTurns: 2, skillRefs: [], toolNames: ['list_risks'], instructions: 'Read.', name: 'risk_reader' },
        ])!;
        expect(Object.keys(JSON.parse(json)[0])).toEqual(['name', 'instructions', 'toolNames', 'skillRefs', 'maxTurns']);
    });

    it('shows the approver each sub-agent\'s skills, or that it has none, in name order', () => {
        const text = describeSubagentsForReview([
            sub({ name: 'c_reader' }),
            sub({ name: 'a_reader', skillRefs: [VERSION.skillRefs[2], VERSION.skillRefs[1]] }),
            sub({ name: 'b_reader' }),
        ]);
        const blocks = text.split('\n\n');
        expect(blocks.map((b) => b.split('\n')[0])).toEqual(['Sub-agent: a_reader', 'Sub-agent: b_reader', 'Sub-agent: c_reader']);
        expect(blocks[0].split('\n')[2]).toBe('Skills: repository:audit-narrative, tenant:close-review');
        expect(blocks[1].split('\n')[2]).toBe('Skills: (none)');
    });
});
