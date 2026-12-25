/**
 * The pure rules of a checklist record (Islestone module A33b): which sections are
 * open, what a result still owes its check, what completion refuses (zero is never
 * complete), the plan of a move onto a newer version, and the canonical text the
 * hashes are taken over.
 *
 * Islestone's `tests/unit/checklists/record-rules.test.ts` (4.5b), same licensor.
 */
import fc from 'fast-check';

import { canonicalSectionResults, canonicalChecklistRecord, type CanonicalResult } from '@/lib/pm/checklists/canonical';
import { completionProblems, mayComplete, resultGaps, sectionReady, type JudgedCheck, type JudgedSection } from '@/lib/pm/checklists/completion';
import { sectionGates, type GateSection } from '@/lib/pm/checklists/section-gates';
import { planChecklistRecordMove, type MoveInput, type MoveSection } from '@/lib/pm/checklists/record-move';

const NONE = { available: 0, checking: 0, held: 0 };
const plain = { evidenceRequired: false, failNeedsWorkItem: false, notApplicableAllowed: true };
const passed = { value: 'PASSED' as const, hasWorkItem: false, evidence: NONE };

describe('sectionGates', () => {
    it('opens every section when none asks a sign-off', () => {
        const gates = sectionGates([{ id: 'a', position: 0, signOff: null }, { id: 'b', position: 1, signOff: null }]);
        expect([...gates.values()].map((g) => g.state)).toEqual(['open', 'open']);
    });

    it('makes every later section wait for the first unsigned sign-off before it', () => {
        const gates = sectionGates([
            { id: 'c', position: 2, signOff: { signed: false } },
            { id: 'a', position: 0, signOff: { signed: true } },
            { id: 'b', position: 1, signOff: { signed: false } },
            { id: 'd', position: 3, signOff: null },
        ]);
        expect(gates.get('a')).toEqual({ state: 'signed', waitsForSectionId: null });
        expect(gates.get('b')).toEqual({ state: 'open', waitsForSectionId: null });
        expect(gates.get('c')).toEqual({ state: 'waiting', waitsForSectionId: 'b' });
        expect(gates.get('d')).toEqual({ state: 'waiting', waitsForSectionId: 'b' });
    });

    it('keeps a signed section signed behind a withdrawn sign-off, and makes the unsigned ones after it wait', () => {
        const gates = sectionGates([
            { id: 'a', position: 0, signOff: { signed: false } },
            { id: 'b', position: 1, signOff: { signed: true } },
            { id: 'c', position: 2, signOff: null },
        ]);
        expect(gates.get('b')?.state).toBe('signed');
        expect(gates.get('c')).toEqual({ state: 'waiting', waitsForSectionId: 'a' });
    });

    it('never leaves a section without a gate, and a waiting one always names an earlier unsigned sign-off', () => {
        const section = fc.record({ signOff: fc.option(fc.record({ signed: fc.boolean() }), { nil: null }) });
        fc.assert(
            fc.property(fc.array(section, { maxLength: 12 }), (rows) => {
                const sections: GateSection[] = rows.map((r, i) => ({ id: `s${i}`, position: i, signOff: r.signOff }));
                const gates = sectionGates(sections);
                expect(gates.size).toBe(sections.length);
                const unsignedBefore = (s: GateSection) => sections.filter((x) => x.position < s.position && x.signOff !== null && !x.signOff.signed);
                const wrong = sections.filter((s) => {
                    const gate = gates.get(s.id)!;
                    if (gate.state === 'signed') return s.signOff?.signed !== true;
                    if (gate.state === 'waiting') return !unsignedBefore(s).some((x) => x.id === gate.waitsForSectionId);
                    return unsignedBefore(s).length > 0;
                });
                expect(wrong).toEqual([]);
            }),
        );
    });
});

describe('resultGaps and sectionReady', () => {
    it('asks a new answer of Not applicable where the check forbids it', () => {
        expect(resultGaps({ id: 'c', ...plain, notApplicableAllowed: false }, { value: 'NOT_APPLICABLE', hasWorkItem: false, evidence: NONE })).toEqual(['NEEDS_NEW_ANSWER']);
    });

    it('asks a work item of a Fail only where the check says so', () => {
        const failed = { value: 'FAILED' as const, hasWorkItem: false, evidence: NONE };
        expect(resultGaps({ id: 'c', ...plain, failNeedsWorkItem: true }, failed)).toEqual(['WORK_ITEM_REQUIRED']);
        expect(resultGaps({ id: 'c', ...plain, failNeedsWorkItem: true }, { ...failed, hasWorkItem: true })).toEqual([]);
        expect(resultGaps({ id: 'c', ...plain }, failed)).toEqual([]);
    });

    it('asks available evidence, never of Not applicable, and holds a result with a file still checking or held', () => {
        const check = { id: 'c', ...plain, evidenceRequired: true };
        expect(resultGaps(check, passed)).toEqual(['EVIDENCE_REQUIRED']);
        expect(resultGaps(check, { ...passed, evidence: { available: 0, checking: 1, held: 0 } })).toEqual(['EVIDENCE_REQUIRED', 'EVIDENCE_CHECKING']);
        expect(resultGaps(check, { ...passed, evidence: { available: 1, checking: 0, held: 1 } })).toEqual(['EVIDENCE_HELD']);
        expect(resultGaps(check, { value: 'NOT_APPLICABLE', hasWorkItem: false, evidence: NONE })).toEqual([]);
    });

    it('never calls a section of no checks ready', () => {
        expect(sectionReady([])).toBe(false);
        expect(sectionReady([{ id: 'c', ...plain, result: passed }])).toBe(true);
        expect(sectionReady([{ id: 'c', ...plain, result: passed }, { id: 'd', ...plain, result: null }])).toBe(false);
    });
});

describe('completionProblems', () => {
    const check = (id: string, over: Partial<JudgedCheck> = {}): JudgedCheck => ({ id, ...plain, result: passed, ...over });

    it('refuses a record of no checks: zero is never complete', () => {
        expect(mayComplete([])).toBe(false);
        expect(mayComplete([{ id: 's', signOffRequired: false, signed: false, checks: [] }])).toBe(false);
        expect(completionProblems([])).toEqual([{ reason: 'CHECKS_WITHOUT_RESULT', count: 0, ids: [] }]);
    });

    it('answers in the fixed order, counting each kind once per check', () => {
        const sections: JudgedSection[] = [
            {
                id: 's1',
                signOffRequired: true,
                signed: false,
                checks: [check('a', { result: null }), check('b', { evidenceRequired: true }), check('c', { failNeedsWorkItem: true, result: { value: 'FAILED', hasWorkItem: false, evidence: NONE } })],
            },
            { id: 's2', signOffRequired: false, signed: false, checks: [check('d')] },
        ];
        expect(completionProblems(sections)).toEqual([
            { reason: 'CHECKS_WITHOUT_RESULT', count: 1, ids: ['a'] },
            { reason: 'WORK_ITEM_REQUIRED', count: 1, ids: ['c'] },
            { reason: 'EVIDENCE_REQUIRED', count: 1, ids: ['b'] },
            { reason: 'SIGN_OFF_MISSING', count: 1, ids: ['s1'] },
        ]);
    });

    it('completes only when every check is answered without a gap and every asked sign-off is signed', () => {
        const sections: JudgedSection[] = [{ id: 's1', signOffRequired: true, signed: true, checks: [check('a')] }];
        expect(mayComplete(sections)).toBe(true);
        expect(mayComplete([{ ...sections[0]!, signed: false }])).toBe(false);
    });

    it('holds for any record: complete means at least one check, none unanswered, no gap, no unsigned sign-off', () => {
        const value = fc.constantFrom('PASSED' as const, 'FAILED' as const, 'NOT_APPLICABLE' as const);
        const evidence = fc.record({ available: fc.nat(2), checking: fc.nat(1), held: fc.nat(1) });
        const judged = fc.record({
            evidenceRequired: fc.boolean(),
            failNeedsWorkItem: fc.boolean(),
            notApplicableAllowed: fc.boolean(),
            result: fc.option(fc.record({ value, hasWorkItem: fc.boolean(), evidence }), { nil: null }),
        });
        const section = fc.record({ signOffRequired: fc.boolean(), signed: fc.boolean(), checks: fc.array(judged, { maxLength: 4 }) });
        fc.assert(
            fc.property(fc.array(section, { maxLength: 5 }), (rows) => {
                const sections: JudgedSection[] = rows.map((s, si) => ({ id: `s${si}`, signOffRequired: s.signOffRequired, signed: s.signed, checks: s.checks.map((c, ci) => ({ id: `c${si}-${ci}`, ...c })) }));
                const checks = sections.flatMap((s) => s.checks);
                const expected =
                    checks.length > 0 &&
                    checks.every((c) => c.result !== null && resultGaps(c, c.result).length === 0) &&
                    sections.every((s) => !s.signOffRequired || s.signed);
                expect(mayComplete(sections)).toBe(expected);
            }),
        );
    });
});

describe('planChecklistRecordMove', () => {
    const section = (id: string, key: string, hash: string, checks: Array<[string, string]>, over: Partial<MoveSection> = {}): MoveSection => ({
        id,
        sectionKey: key,
        signOffRequired: true,
        contentHash: hash,
        defaultSignerUserId: null,
        checks: checks.map(([cid, ckey]) => ({ id: cid, checkKey: ckey, ...plain })),
        ...over,
    });
    const base = (over: Partial<MoveInput>): MoveInput => ({
        from: { sections: [] },
        to: { sections: [] },
        results: [],
        signOffs: [],
        namedSigners: {},
        eligibleSignerIds: new Set(['u1', 'u2']),
        ...over,
    });

    it('carries results by key, keeps a removed check\'s result apart, and lists the new checks', () => {
        const plan = planChecklistRecordMove(
            base({
                from: { sections: [section('os', 'S', 'h1', [['oa', 'A'], ['ob', 'B']], { signOffRequired: false })] },
                to: { sections: [section('ns', 'S', 'h2', [['na', 'A'], ['nc', 'C']], { signOffRequired: false })] },
                results: [
                    { id: 'r1', checkId: 'oa', ...passed },
                    { id: 'r2', checkId: 'ob', ...passed },
                ],
            }),
        );
        expect(plan.carried).toEqual([{ resultId: 'r1', fromCheckId: 'oa', toCheckId: 'na' }]);
        expect(plan.removed).toEqual([{ resultId: 'r2', checkId: 'ob' }]);
        expect(plan.newCheckIds).toEqual(['nc']);
        expect(plan.signOffs).toEqual([]);
    });

    it('reports a carried result its new check refuses, and carries it all the same', () => {
        const to = section('ns', 'S', 'h2', [['na', 'A']], { signOffRequired: false });
        const plan = planChecklistRecordMove(
            base({
                from: { sections: [section('os', 'S', 'h1', [['oa', 'A']], { signOffRequired: false })] },
                to: { sections: [{ ...to, checks: [{ id: 'na', checkKey: 'A', ...plain, notApplicableAllowed: false }] }] },
                results: [{ id: 'r1', checkId: 'oa', value: 'NOT_APPLICABLE', hasWorkItem: false, evidence: NONE }],
            }),
        );
        expect(plan.carried).toHaveLength(1);
        expect(plan.needsNewAnswer).toEqual([{ resultId: 'r1', toCheckId: 'na', gaps: ['NEEDS_NEW_ANSWER'] }]);
    });

    it('carries a sign-off only while its section\'s content hash is the same, and withdraws it otherwise', () => {
        const input = base({
            from: { sections: [section('o1', 'S1', 'same', [['oa', 'A']]), section('o2', 'S2', 'old', [['ob', 'B']])] },
            to: { sections: [section('n1', 'S1', 'same', [['na', 'A']]), section('n2', 'S2', 'new', [['nb', 'B']])] },
            signOffs: [
                { id: 'so1', sectionId: 'o1', signerUserId: 'u1', signed: true },
                { id: 'so2', sectionId: 'o2', signerUserId: 'u2', signed: true },
            ],
        });
        const plan = planChecklistRecordMove(input);
        expect(plan.supersededSignOffIds).toEqual(['so1', 'so2']);
        expect(plan.signOffs).toEqual([
            { sectionId: 'n1', sectionKey: 'S1', carriedFromSignOffId: 'so1', signerUserId: 'u1' },
            { sectionId: 'n2', sectionKey: 'S2', carriedFromSignOffId: null, signerUserId: 'u2' },
        ]);
        expect(plan.withdrawn).toEqual([{ signOffId: 'so2', sectionKey: 'S2', signerUserId: 'u2' }]);
        expect(plan.signerRequired).toEqual([]);
    });

    it('withdraws a signed sign-off whose section no longer asks one, and writes no row for it', () => {
        const plan = planChecklistRecordMove(
            base({
                from: { sections: [section('o1', 'S1', 'h', [['oa', 'A']])] },
                to: { sections: [section('n1', 'S1', 'h', [['na', 'A']], { signOffRequired: false })] },
                signOffs: [{ id: 'so1', sectionId: 'o1', signerUserId: 'u1', signed: true }],
            }),
        );
        expect(plan.signOffs).toEqual([]);
        expect(plan.withdrawn).toEqual([{ signOffId: 'so1', sectionKey: 'S1', signerUserId: 'u1' }]);
    });

    it('takes the named signer, else the old one while eligible, else the suggestion, else asks for one', () => {
        const from = { sections: [section('o1', 'S1', 'old', [['oa', 'A']])] };
        const to = (suggested: string | null) => ({ sections: [section('n1', 'S1', 'new', [['na', 'A']], { defaultSignerUserId: suggested }), section('n2', 'S2', 'x', [['nb', 'B']], { defaultSignerUserId: suggested })] });
        const gone = [{ id: 'so1', sectionId: 'o1', signerUserId: 'left', signed: false }];
        expect(planChecklistRecordMove(base({ from, to: to(null), signOffs: gone })).signerRequired).toEqual(['S1', 'S2']);
        expect(planChecklistRecordMove(base({ from, to: to('u2'), signOffs: gone })).signOffs.map((s) => s.signerUserId)).toEqual(['u2', 'u2']);
        expect(planChecklistRecordMove(base({ from, to: to('left'), signOffs: gone })).signerRequired).toEqual(['S1', 'S2']);
        const named = planChecklistRecordMove(base({ from, to: to(null), signOffs: gone, namedSigners: { S1: 'u1', S2: 'u2' } }));
        expect(named.signerRequired).toEqual([]);
        expect(named.signOffs.map((s) => s.signerUserId)).toEqual(['u1', 'u2']);
        const kept = planChecklistRecordMove(base({ from, to: to(null), signOffs: [{ id: 'so1', sectionId: 'o1', signerUserId: 'u1', signed: false }], namedSigners: { S2: 'u2' } }));
        expect(kept.signOffs.map((s) => s.signerUserId)).toEqual(['u1', 'u2']);
    });

    it('accounts for every live result exactly once, whatever the two versions hold', () => {
        const keys = fc.uniqueArray(fc.constantFrom('A', 'B', 'C', 'D', 'E', 'F'), { maxLength: 6 });
        fc.assert(
            fc.property(keys, keys, fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }), (oldKeys, newKeys, answered) => {
                const from = { sections: [section('os', 'S', 'h', oldKeys.map((k) => [`o${k}`, k] as [string, string]), { signOffRequired: false })] };
                const to = { sections: [section('ns', 'S', 'h', newKeys.map((k) => [`n${k}`, k] as [string, string]), { signOffRequired: false })] };
                const results = oldKeys.filter((_, i) => answered[i]).map((k) => ({ id: `r${k}`, checkId: `o${k}`, ...passed }));
                const plan = planChecklistRecordMove(base({ from, to, results }));
                expect([...plan.carried.map((c) => c.resultId), ...plan.removed.map((r) => r.resultId)].sort()).toEqual(results.map((r) => r.id).sort());
                expect(plan.carried.every((c) => (newKeys as string[]).includes(c.toCheckId.slice(1)))).toBe(true);
                // New is a check the version left did not have, answered there or not.
                expect([...plan.newCheckIds].sort()).toEqual(newKeys.filter((k) => !(oldKeys as string[]).includes(k)).map((k) => `n${k}`).sort());
            }),
        );
    });
});

describe('the canonical texts', () => {
    const result = (checkKey: string, over: Partial<CanonicalResult> = {}): CanonicalResult => ({
        checkKey,
        value: 'PASSED',
        recordedByUserId: 'u1',
        recordedAt: '2027-01-13T10:00:00.000Z',
        remarkHash: null,
        workItemId: null,
        workItemOpenedHere: false,
        evidenceHashes: [],
        ...over,
    });

    it('does not depend on the order of results or of a result\'s evidence', () => {
        const a = result('A', { evidenceHashes: ['2', '1'] });
        const b = result('B');
        expect(canonicalSectionResults('S', 'h', [a, b])).toBe(canonicalSectionResults('S', 'h', [b, { ...a, evidenceHashes: ['1', '2'] }]));
        const whole = { versionId: 'v', versionContentHash: 'vh', results: [a, b], removed: [], signOffs: [] };
        expect(canonicalChecklistRecord(whole)).toBe(canonicalChecklistRecord({ ...whole, results: [b, a] }));
    });

    it('changes with every field of a result, with the section and with a sign-off', () => {
        const a = result('A');
        const text = canonicalSectionResults('S', 'h', [a]);
        const changes: Array<Partial<CanonicalResult>> = [
            { value: 'FAILED' },
            { recordedByUserId: 'u2' },
            { recordedAt: '2027-01-13T10:00:01.000Z' },
            { remarkHash: 'r' },
            { workItemId: 'w' },
            { workItemOpenedHere: true },
            { evidenceHashes: ['e'] },
        ];
        expect(changes.filter((change) => canonicalSectionResults('S', 'h', [{ ...a, ...change }]) === text)).toEqual([]);
        expect(canonicalSectionResults('T', 'h', [a])).not.toBe(text);
        expect(canonicalSectionResults('S', 'i', [a])).not.toBe(text);
        const whole = { versionId: 'v', versionContentHash: 'vh', results: [a], removed: [], signOffs: [] };
        expect(canonicalChecklistRecord({ ...whole, signOffs: [{ sectionKey: 'S', signedByUserId: 'u1', signedAt: 't', resultsHash: 'x' }] })).not.toBe(canonicalChecklistRecord(whole));
        expect(canonicalChecklistRecord({ ...whole, removed: [{ resultId: 'r', removedInVersionNumber: 2, result: a }] })).not.toBe(canonicalChecklistRecord(whole));
    });

    it('names its domain, so a section text never equals a record text', () => {
        expect(canonicalSectionResults('S', 'h', []).startsWith('pm-checklist-section-results/1\n')).toBe(true);
        expect(canonicalChecklistRecord({ versionId: 'v', versionContentHash: 'h', results: [], removed: [], signOffs: [] }).startsWith('pm-checklist-record/1\n')).toBe(true);
    });
});
