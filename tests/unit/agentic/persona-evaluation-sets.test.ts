/**
 * EVERY PERSONA'S EVALUATION SET (agent personas, Step 5; `evals/personas/`).
 *
 * No model is asked here. What CI can hold is that each set belongs to the exact
 * text it was written for, and that every case tells a right answer from the
 * likely wrong one: both are written down
 * (`tests/fixtures/persona-evaluation-answers.json`) and graded by the grader the
 * recorder uses. A record under `evals/personas/records/` is recomputed and must
 * be for the committed set; none is required, so a missing one is never read as a
 * pass.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { answerPasses, checkEvaluationRecord, checkEvaluationSet, type SkillEvaluationSet } from '@/lib/agentic/flue/skills/evaluation-record';
import { canonicalJson } from '@/lib/canonical-json';
import { operatorInstructionsLines } from '@/lib/agentic/operator-instructions';
import { AGENT_PERSONAS } from '@/lib/agentic/personas';
import { TOOL_RUNNER_PREAMBLE } from '@/lib/agentic/tool-runner/params';
import { personaRecordPath, personaSetPath, personaSubject, personaSystemPrompt, readPersonaSet } from '../../../scripts/persona-evaluation';
import answers from '../../fixtures/persona-evaluation-answers.json';

const ANSWERS = answers as Record<string, Record<string, { right: string; wrong: string }>>;
const EACH = AGENT_PERSONAS.map((p) => [p.key, p] as const);

function setOf(p: (typeof AGENT_PERSONAS)[number]): SkillEvaluationSet {
    const check = checkEvaluationSet(readPersonaSet(p.key), personaSubject(p));
    if (!check.ok) throw new Error(`${p.key}: ${check.reason} ${check.detail}`);
    return check.set;
}

const recordOf = (p: (typeof AGENT_PERSONAS)[number], side: 'right' | 'wrong') => ({
    set: setOf(p),
    model: { provider: 'scripted', revision: 'not-a-model' },
    ranAt: '2026-12-21T00:00:00.000Z',
    answers: setOf(p).cases.map((c) => ({ caseId: c.id, answer: ANSWERS[p.key][c.id][side] })),
});

/** Why this record does not vouch for the persona's committed set, or null. The recorded set may be an older one. */
function recordRefusal(record: { set: unknown }, p: (typeof AGENT_PERSONAS)[number]): string | null {
    const check = checkEvaluationRecord(record, personaSubject(p));
    if (!check.ok) return check.reason;
    return canonicalJson(record.set) === canonicalJson(readPersonaSet(p.key)) ? null : 'SET_MISMATCH';
}

const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9-]{4,}/g) ?? []);

describe('the personas’ evaluation sets', () => {
    it('there is one set per persona and none for a persona that no longer exists', () => {
        const onDisk = fs.readdirSync(path.dirname(personaSetPath('x'))).sort();
        expect(onDisk).toEqual(AGENT_PERSONAS.map((p) => `${p.key}.json`).sort());
    });

    it.each(EACH)('%s: every case tells the right answer from the wrong one', (_key, p) => {
        const set = setOf(p);
        expect(Object.keys(ANSWERS[p.key]).sort()).toEqual(set.cases.map((c) => c.id).sort());
        expect(set.cases.filter((c) => !answerPasses(c.expect, ANSWERS[p.key][c.id].right)).map((c) => c.id)).toEqual([]);
        expect(set.cases.filter((c) => answerPasses(c.expect, ANSWERS[p.key][c.id].wrong)).map((c) => c.id)).toEqual([]);
        expect(checkEvaluationRecord(recordOf(p, 'right'), personaSubject(p)).ok).toBe(true);
        expect(checkEvaluationRecord(recordOf(p, 'wrong'), personaSubject(p))).toMatchObject({ ok: false, reason: 'BELOW_THRESHOLD' });
    });

    // A wrong answer in words of its own fails any case, and proves nothing about it.
    it.each(EACH)('%s: every wrong answer reuses the words of its case', (_key, p) => {
        const shared = setOf(p).cases.map((c) => {
            const input = words(c.input);
            const [, body] = ANSWERS[p.key][c.id].wrong.split('decides what to do with it. ');
            return [c.id, [...words(body.split('\n')[0])].filter((w) => input.has(w)).length] as const;
        });
        expect(shared.filter(([, n]) => n < 3)).toEqual([]);
    });

    it.each(EACH)('%s: a changed text or version no longer matches its set', (_key, p) => {
        const subject = personaSubject(p);
        expect(checkEvaluationSet(readPersonaSet(p.key), { ...subject, instructions: `${p.instructions} ` })).toMatchObject({ reason: 'HASH_MISMATCH' });
        expect(checkEvaluationSet(readPersonaSet(p.key), { ...subject, metadata: { version: String(p.version + 1) } })).toMatchObject({ reason: 'VERSION_MISMATCH' });
    });

    it.each(EACH)('%s: the model is asked with the preamble and instructions a run sends', (_key, p) => {
        expect(personaSystemPrompt(p).startsWith(TOOL_RUNNER_PREAMBLE)).toBe(true);
        expect(personaSystemPrompt(p)).toContain(operatorInstructionsLines({ instructions: p.instructions } as never).join('\n'));
    });

    it.each(EACH)('%s: a record for other cases does not vouch for the committed set', (_key, p) => {
        const record = recordOf(p, 'right');
        expect(recordRefusal(record, p)).toBeNull();
        const [first, ...rest] = record.set.cases;
        const older = { ...record, set: { ...record.set, cases: [{ ...first, input: `${first.input} ` }, ...rest] } };
        expect(checkEvaluationRecord(older, personaSubject(p)).ok).toBe(true);
        expect(recordRefusal(older, p)).toBe('SET_MISMATCH');
    });

    it('a committed record passes when recomputed, is for the committed set, and names a persona', () => {
        const files = fs.readdirSync(path.dirname(personaRecordPath('x'))).filter((f) => f.endsWith('.json'));
        const refused = files.map((f) => {
            const p = AGENT_PERSONAS.find((x) => `${x.key}.json` === f);
            return [f, p ? recordRefusal(JSON.parse(fs.readFileSync(personaRecordPath(p.key), 'utf8')) as { set: unknown }, p) : 'NO_SUCH_PERSONA'];
        });
        expect(refused.filter(([, why]) => why !== null)).toEqual([]);
    });
});
