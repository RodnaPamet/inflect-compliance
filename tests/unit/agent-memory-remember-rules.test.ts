/**
 * Agent memory, Step 6 (remember): the pure rules and the admission refusal.
 * `docs/agent-memory-design.md`, owner decision D-MEM-8.
 */
jest.mock('@/env', () => ({ env: {} }));

import { AGENT_DRIVERS } from '@/lib/agentic/agent-driver';
import { remembers, runsMemoryRemember } from '@/lib/agentic/agent-profile';
import { assertEngineRunsProfiles } from '@/app-layer/usecases/agent-profile-runs';
import type { ProfileRunSpec } from '@/lib/agentic/workflow-types';
import {
    REMEMBER_MATERIAL_MAX_CHARS,
    REMEMBER_REFUSALS,
    REMEMBER_RESULT_MAX_CHARS,
    RUN_MATERIAL_OPEN,
    applyDecisions,
    buildRememberMaterial,
    parseDecisionAnswer,
    parseExtractionAnswer,
    personMentionsOf,
    personRuleOf,
    rememberRefusal,
    type RememberEligibilityInput,
} from '@/lib/agentic/memory/remember-rules';
import { AGENT_MEMORY_REMEMBER_ACTIVE } from '@/lib/agentic/memory/remember-brake';

const ELIGIBLE: RememberEligibilityInput = {
    brakeReleased: true,
    effectiveMode: 'RECALL_AND_REMEMBER',
    testRun: false,
    a2aStarted: false,
    personalSource: false,
    guardMode: 'balanced',
    stepsLeft: 10,
    tokensLeft: 100_000,
    tokenReserve: 30_000,
    materialEmpty: false,
};

describe('1. whether a run remembers', () => {
    it('remembers when every term holds', () => {
        expect(rememberRefusal(ELIGIBLE)).toBeNull();
    });

    it('names each refusal, and asks them in the published order', () => {
        const cases: [RememberEligibilityInput, string][] = [
            [{ ...ELIGIBLE, brakeReleased: false }, 'BRAKE'],
            [{ ...ELIGIBLE, effectiveMode: 'RECALL' }, 'NOT_REMEMBERING'],
            [{ ...ELIGIBLE, effectiveMode: 'OFF' }, 'NOT_REMEMBERING'],
            [{ ...ELIGIBLE, testRun: true }, 'TEST_RUN'],
            [{ ...ELIGIBLE, a2aStarted: true }, 'A2A_STARTED'],
            [{ ...ELIGIBLE, personalSource: true }, 'PERSONAL_SOURCE'],
            [{ ...ELIGIBLE, guardMode: 'audit' }, 'GUARD_AUDIT_MODE'],
            [{ ...ELIGIBLE, stepsLeft: 1 }, 'BUDGET_SPENT'],
            [{ ...ELIGIBLE, tokensLeft: 29_999 }, 'BUDGET_SPENT'],
            [{ ...ELIGIBLE, materialEmpty: true }, 'NOTHING_TO_READ'],
        ];
        for (const [input, reason] of cases) expect(rememberRefusal(input)).toBe(reason);
        // Every term failing: the first in order is the one named.
        const all: RememberEligibilityInput = {
            brakeReleased: false,
            effectiveMode: 'OFF',
            testRun: true,
            a2aStarted: true,
            personalSource: true,
            guardMode: 'audit',
            stepsLeft: 0,
            tokensLeft: 0,
            tokenReserve: 1,
            materialEmpty: true,
        };
        expect(rememberRefusal(all)).toBe(REMEMBER_REFUSALS[0]);
        expect(rememberRefusal({ ...all, brakeReleased: true })).toBe('NOT_REMEMBERING');
        expect(rememberRefusal({ ...all, brakeReleased: true, effectiveMode: 'RECALL_AND_REMEMBER' })).toBe('TEST_RUN');
    });

    it('the brake is a boolean constant (released in its own commit)', () => {
        expect(typeof AGENT_MEMORY_REMEMBER_ACTIVE).toBe('boolean');
    });
});

describe('2. the material', () => {
    const toolResult = (text: string, isError = false) => ({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text }], ...(isError ? { is_error: true } : {}) }],
    });

    it('reads the task, every guard-released result and the answer, fenced as data', () => {
        const m = buildRememberMaterial({
            messages: [
                { role: 'user', content: 'Review the access log.' },
                { role: 'assistant', content: [{ type: 'text', text: 'model thinking aloud' }] },
                toolResult('Result one'),
                toolResult('Refused', true),
                { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u', content: 'Result two' }] },
            ],
            finalText: 'Done.',
        });
        expect(m.empty).toBe(false);
        expect(m.results).toBe(2);
        expect(m.text.startsWith(RUN_MATERIAL_OPEN)).toBe(true);
        expect(m.text).toContain('Review the access log.');
        expect(m.text).toContain('Result one');
        expect(m.text).toContain('Result two');
        expect(m.text).toContain('Done.');
        // An error result and the model's own intermediate turns are not read.
        expect(m.text).not.toContain('Refused');
        expect(m.text).not.toContain('model thinking aloud');
    });

    it('is empty with no result and no answer', () => {
        expect(buildRememberMaterial({ messages: [{ role: 'user', content: 'task' }], finalText: '  ' }).empty).toBe(true);
    });

    it('cuts each result, and leaves out the OLDEST results to stay within its bound', () => {
        const results = Array.from({ length: 40 }, (_, i) => toolResult(`${String(i).padStart(2, '0')}:${'x'.repeat(5_000)}`));
        const m = buildRememberMaterial({ messages: [{ role: 'user', content: 'task' }, ...results], finalText: 'answer' });
        expect(m.text.length).toBeLessThanOrEqual(REMEMBER_MATERIAL_MAX_CHARS);
        expect(m.resultsDropped).toBeGreaterThan(0);
        expect(m.results + m.resultsDropped).toBe(40);
        expect(m.text).not.toContain('00:');
        expect(m.text).toContain('39:');
        expect(m.text).toContain('earlier tool result(s) left out');
        expect(m.text).not.toContain('x'.repeat(REMEMBER_RESULT_MAX_CHARS + 1));
    });
});

describe('3. the two answers are read strictly', () => {
    it('reads a fenced or bare JSON extraction', () => {
        const facts = { facts: [{ text: ' Evidence goes to the GRC folder. ', category: 'PREFERENCE', namesPerson: false }] };
        expect(parseExtractionAnswer(JSON.stringify(facts))).toEqual([
            { text: 'Evidence goes to the GRC folder.', category: 'PREFERENCE', namesPerson: false },
        ]);
        expect(parseExtractionAnswer('Here you go:\n```json\n' + JSON.stringify(facts) + '\n```')).toHaveLength(1);
        expect(parseExtractionAnswer(JSON.stringify({ facts: [] }))).toEqual([]);
    });

    it('refuses anything else: prose, an unknown kind, an extra member, too many or too long', () => {
        expect(parseExtractionAnswer('I learned that evidence goes to the GRC folder.')).toBeNull();
        expect(parseExtractionAnswer(JSON.stringify({ facts: [{ text: 'a', category: 'HEALTH', namesPerson: false }] }))).toBeNull();
        expect(
            parseExtractionAnswer(JSON.stringify({ facts: [{ text: 'a', category: 'FACT', namesPerson: false, id: 'x' }] })),
        ).toBeNull();
        expect(parseExtractionAnswer(JSON.stringify({ facts: [], note: 'x' }))).toBeNull();
        const many = Array.from({ length: 21 }, () => ({ text: 'a', category: 'FACT', namesPerson: false }));
        expect(parseExtractionAnswer(JSON.stringify({ facts: many }))).toBeNull();
        expect(
            parseExtractionAnswer(JSON.stringify({ facts: [{ text: 'a'.repeat(301), category: 'FACT', namesPerson: false }] })),
        ).toBeNull();
    });

    it('reads decisions strictly', () => {
        expect(parseDecisionAnswer(JSON.stringify({ decisions: [{ fact: 0, action: 'SUPERSEDE', memoryId: 'm1' }] }))).toEqual([
            { fact: 0, action: 'SUPERSEDE', memoryId: 'm1' },
        ]);
        expect(parseDecisionAnswer(JSON.stringify({ decisions: [{ fact: 0, action: 'DELETE' }] }))).toBeNull();
        expect(parseDecisionAnswer('ADD all of them')).toBeNull();
    });
});

describe('4. people (owner decision D-MEM-8)', () => {
    it('finds addresses and telephone numbers, and does not read a date as a number', () => {
        expect(personMentionsOf('Ask Ana@Example.com about it')).toEqual({ emails: ['ana@example.com'], hasPhone: false });
        expect(personMentionsOf('Call +359 88 123 4567').hasPhone).toBe(true);
        expect(personMentionsOf('Call 0888 123 456 7').hasPhone).toBe(true);
        expect(personMentionsOf('The review closed on 2026-12-21T10:00:00Z.').hasPhone).toBe(false);
        expect(personMentionsOf('The review closed on 21.12.2026.').hasPhone).toBe(false);
        expect(personMentionsOf('ISO 27001:2022 control A.8.29 applies.').hasPhone).toBe(false);
    });

    it('keeps a fact naming nobody, links one address, and drops the rest', () => {
        expect(personRuleOf({ text: 'Evidence goes to the GRC folder.', namesPerson: false })).toEqual({ kind: 'KEEP' });
        expect(personRuleOf({ text: 'ana@example.com approves vendor reviews.', namesPerson: true })).toEqual({
            kind: 'LINK',
            email: 'ana@example.com',
        });
        expect(personRuleOf({ text: 'Ana approves vendor reviews.', namesPerson: true })).toEqual({ kind: 'DROP' });
        expect(personRuleOf({ text: 'a@x.com and b@x.com share it.', namesPerson: true })).toEqual({ kind: 'DROP' });
        expect(personRuleOf({ text: 'ana@example.com, +359 88 123 4567', namesPerson: true })).toEqual({ kind: 'DROP' });
    });
});

describe('5. the decisions', () => {
    const facts = [
        { text: 'f0', category: 'FACT' as const, subjectUserId: null },
        { text: 'f1', category: 'FACT' as const, subjectUserId: null },
        { text: 'f2', category: 'FACT' as const, subjectUserId: null },
        { text: 'f3', category: 'FACT' as const, subjectUserId: 'u1' },
    ];
    const neighbours = [[], ['m1', 'm2'], ['m3'], ['m4']];

    it('adds a fact with no neighbour whatever the answer says, and applies the rest', () => {
        const out = applyDecisions(facts, neighbours, [
            { fact: 0, action: 'NONE' },
            { fact: 1, action: 'SUPERSEDE', memoryId: 'm2' },
            { fact: 1, action: 'ADD' },
            { fact: 2, action: 'NONE' },
            { fact: 3, action: 'SUPERSEDE', memoryId: 'm9' },
        ]);
        expect(out.items).toEqual([
            { text: 'f0', category: 'FACT', subjectUserId: null, supersedesId: null },
            { text: 'f1', category: 'FACT', subjectUserId: null, supersedesId: 'm2' },
            // A memory that was not shown for this fact is never retired: the fact is added.
            { text: 'f3', category: 'FACT', subjectUserId: 'u1', supersedesId: null },
        ]);
        expect(out.none).toBe(1);
        expect(out.supersedeOutsideNeighbours).toBe(1);
    });

    it('reads a fact with neighbours and no decision as NONE', () => {
        const out = applyDecisions(facts, neighbours, []);
        expect(out.items.map((i) => i.text)).toEqual(['f0']);
        expect(out.none).toBe(3);
    });
});

describe('6. admission: the engines that remember (owner decisions D-MEM-8 and D-MEM-9)', () => {
    const profile = (mode: 'RECALL' | 'RECALL_AND_REMEMBER'): ProfileRunSpec =>
        ({
            profileId: 'p',
            agentId: 'a',
            versionId: 'v',
            version: 1,
            instructions: 'x',
            instructionsHash: 'h',
            toolNames: ['recall_memory'],
            skillRefs: [],
            modelTier: 'balanced',
            effort: 'medium',
            maxTurns: 4,
            outputKind: 'ANSWER_AND_PROPOSALS',
            allowedTriggers: ['ASK'],
            memory: { mode, retentionDays: mode === 'RECALL_AND_REMEMBER' ? 30 : null, categories: ['FACT'] },
        }) as ProfileRunSpec;

    it('says for every engine, and only the Tool Runner and Managed Agents are true (Steps 6 and 7)', () => {
        expect(AGENT_DRIVERS.filter((d) => runsMemoryRemember(d))).toEqual(['tool-runner', 'managed-agents']);
        expect(remembers({ mode: 'RECALL_AND_REMEMBER' })).toBe(true);
        expect(remembers({ mode: 'RECALL' })).toBe(false);
        expect(remembers(undefined)).toBe(false);
    });

    it('admits a version that remembers on both engines that run profiles (Steps 6 and 7)', () => {
        expect(() => assertEngineRunsProfiles('tool-runner', profile('RECALL_AND_REMEMBER'))).not.toThrow();
        expect(() => assertEngineRunsProfiles('managed-agents', profile('RECALL_AND_REMEMBER'))).not.toThrow();
        // `PROFILE_MEMORY_REMEMBER_NOT_RUNNABLE` stays for an engine that runs
        // profiles and does not remember; none does today, so every engine that
        // runs no profile is refused before it, by its own rule.
        expect(() => assertEngineRunsProfiles('flue', profile('RECALL_AND_REMEMBER'))).toThrow(
            /PROFILE_ENGINE_CANNOT_RUN_PROFILES/,
        );
    });
});
