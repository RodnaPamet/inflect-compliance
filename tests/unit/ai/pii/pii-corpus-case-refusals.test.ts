/**
 * The PII fixture corpus refuses a case set it cannot score honestly: two cases
 * under one id, an empty text on anything but a missing-input case, a task case
 * with nothing to find, and a span outside its text. Scoring a record against a
 * corpus that fails its schema, or a record that fails its own, is refused by
 * name with the first problem as its detail.
 */
import { PiiFixtureCorpusSchema, scorePiiRecord } from '@/lib/ai/pii/evaluation-record';
import { corpus, corpusText, passingRecord, type RawCorpus } from './pii-record-helpers';

function issues(mutate: (c: RawCorpus) => void): string[] {
    const c = corpus();
    mutate(c);
    const r = PiiFixtureCorpusSchema.safeParse(c);
    return r.success ? [] : r.error.issues.map((i) => i.message);
}

describe('PII fixture corpus — case refusals', () => {
    it('accepts the unaltered synthetic corpus', () => {
        expect(issues(() => undefined)).toEqual([]);
    });

    it('refuses two cases under one id', () => {
        expect(
            issues((c) => {
                c.cases[1].id = c.cases[0].id;
            }),
        ).toContain('case ids are unique');
    });

    it('refuses an empty text on a case that is not a missing-input case', () => {
        expect(
            issues((c) => {
                const refusal = c.cases.find((x) => x.kind === 'refusal')!;
                refusal.text = '';
            }),
        ).toContain('only a missing-input case may be empty');
    });

    it('refuses a task case that carries no span', () => {
        expect(
            issues((c) => {
                c.cases[0].spans = [];
            }),
        ).toContain('a task case carries at least one span');
    });

    it('refuses a span that runs past its text or is empty', () => {
        expect(
            issues((c) => {
                c.cases[0].spans = [{ type: c.cases[0].spans[0].type, start: 4, end: c.cases[0].text.length + 1 }];
            }),
        ).toContain('a span lies inside its text and is non-empty');
        expect(
            issues((c) => {
                c.cases[0].spans = [{ type: c.cases[0].spans[0].type, start: 4, end: 4 }];
            }),
        ).toContain('a span lies inside its text and is non-empty');
    });
});

describe('scorePiiRecord — malformed inputs', () => {
    it('refuses a corpus that parses as JSON but fails the corpus schema, naming the first problem', () => {
        const c = corpus();
        c.cases[1].id = c.cases[0].id;
        const text = corpusText(c);
        expect(scorePiiRecord(passingRecord(text), text)).toEqual({
            ok: false,
            refusal: 'MALFORMED_CORPUS',
            detail: 'case ids are unique',
        });
    });

    it('refuses a record that fails the record schema, with a detail', () => {
        const text = corpusText();
        const score = scorePiiRecord(passingRecord(text, { ranAt: 'yesterday' }), text);
        expect(score.ok).toBe(false);
        if (!score.ok) {
            expect(score.refusal).toBe('MALFORMED_RECORD');
            expect(score.detail.length).toBeGreaterThan(0);
        }
    });
});
