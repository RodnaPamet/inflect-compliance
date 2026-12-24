/**
 * The ARES labelled set (`scripts/rag-eval/labels.ts`, `label-set.ts`): the
 * committed triples are the ones the committed files give, and a set of labels
 * is refused while it could not carry a judge.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
    checkSeedLabels,
    cohensKappa,
    LABEL_QUESTIONS,
    LABEL_SOURCE_RECORDS,
    MIN_LABELS_PER_JUDGE,
    OVERLAP_TRIPLES,
    RUBRIC,
    SECOND_ROUND_DAYS,
    sharedWords,
    statementsOf,
    TRIPLES,
    triplesHash,
    type SeedLabel,
    type SeedLabels,
} from '../../scripts/rag-eval/labels';
import { committedTriples, LABELS_FILE, main, pageData, rebuildState } from '../../scripts/rag-eval/label-set';

const ROOT = path.resolve(__dirname, '../..');
const readJson = (rel: string) => JSON.parse(readFileSync(path.join(ROOT, rel), 'utf-8'));

const committed = committedTriples();
const triples = committed.triples;

describe('the committed triples', () => {
    // Not `toBe('SAME')`: labels stay about the words that were read, so a set
    // that grows or a policy reworded later must not turn this red.
    it('are what the evaluation set, the pinned records and the seed policies give', () => {
        expect(rebuildState()).not.toBe('DIFFERS');
    });

    it('are enough for a judge, with thirty to read twice, half from each way of pairing', () => {
        expect(triples).toHaveLength(TRIPLES);
        expect(new Set(triples.map((t) => t.id)).size).toBe(TRIPLES);
        const twice = triples.filter((t) => t.overlap);
        expect(twice).toHaveLength(OVERLAP_TRIPLES);
        expect(twice.filter((t) => t.pairing === 'closest')).toHaveLength(OVERLAP_TRIPLES / 2);
        expect(triples.filter((t) => t.pairing === 'closest')).toHaveLength(TRIPLES / 2);
    });

    it('hold their passages under the hash of their words, and none from the policy those runs read as a PDF', () => {
        for (const t of triples) {
            expect(t.passage.sourceKey).not.toBe('incident-management-policy');
            expect(createHash('sha256').update(t.passage.text, 'utf8').digest('hex')).toBe(t.passage.contentHash);
        }
    });

    it('hold only statements of the answer the product gave to that question in that record', () => {
        const records = Object.fromEntries(LABEL_SOURCE_RECORDS.map((id) => [id, readJson(`evals/rag/records/${id}.json`)]));
        for (const t of triples) {
            const asked = records[t.recordId].cases.find((c: { caseId: string }) => c.caseId === t.caseId);
            expect(statementsOf(asked.answer)).toContain(t.answer);
            expect(asked.retrieved).toEqual(expect.arrayContaining([expect.objectContaining({ sourceKey: t.passage.sourceKey, chunkIndex: t.passage.chunkIndex })]));
        }
    });

    it('do not tell the labeller how a triple was drawn or whether its passage is the expected one', () => {
        const page = pageData(committed);
        expect(page.triples).toHaveLength(TRIPLES);
        for (const t of page.triples) expect(Object.keys(t).sort()).toEqual(['answer', 'id', 'overlap', 'passage', 'query', 'title']);
        expect(page.triplesHash).toBe(triplesHash(committed));
    });

    it('carry a rubric whose examples are about none of the triples', () => {
        expect(committed.rubric).toEqual(JSON.parse(JSON.stringify(RUBRIC)));
        expect(triples.map((t) => t.query)).not.toContain(RUBRIC.example.question);
    });
});

describe('statementsOf', () => {
    it('takes a paragraph sentence by sentence, and a list item with the line that introduces it', () => {
        expect(statementsOf('The policy says two things. It names two factors:\n\n- **Tokens** and smart cards.\n- Passwords of twelve characters.')).toEqual([
            'It names two factors: Tokens and smart cards.',
            'It names two factors: Passwords of twelve characters.',
        ]);
        expect(statementsOf('The team reviews it once a year. The owner approves every change.')).toEqual(['The team reviews it once a year.', 'The owner approves every change.']);
    });

    it('does not end a sentence inside a page number or a version', () => {
        const s = 'The Documentation section (p. 13) of v1.2 of the policy says that every phase is closed.';
        expect(statementsOf(s)).toEqual([s]);
    });

    it('leaves out headings, table rows, questions, offers and scraps', () => {
        expect(statementsOf('## What the approved policy says about it\n| Level | Name | Description |\nWould you like me to propose a control for this?\nI can draft a control for you to review.\nYes.')).toEqual([]);
        expect(statementsOf('I can not confirm that this happens in practice.')).toHaveLength(1);
    });
});

describe('sharedWords', () => {
    it('is the share of the statement found in the passage', () => {
        expect(sharedWords('visitors wear badges', 'Visitors must wear badges')).toBe(1);
        expect(sharedWords('visitors wear badges always', 'visitors badges')).toBe(0.5);
        expect(sharedWords('a an it', 'anything')).toBe(0);
    });
});

describe('cohensKappa', () => {
    const pairs = (yy: number, yn: number, ny: number, nn: number) => [
        ...Array(yy).fill([true, true]),
        ...Array(yn).fill([true, false]),
        ...Array(ny).fill([false, true]),
        ...Array(nn).fill([false, false]),
    ];
    it('gives the worked figure: 20/5/10/15 is 0.4', () => {
        expect(cohensKappa(pairs(20, 5, 10, 15))).toBeCloseTo(0.4, 10);
    });
    it('is 1 for full agreement, 0 for chance, negative below it', () => {
        expect(cohensKappa(pairs(10, 0, 0, 10))).toBe(1);
        expect(cohensKappa(pairs(5, 5, 5, 5))).toBe(0);
        expect(cohensKappa(pairs(0, 10, 10, 0))).toBe(-1);
    });
    it('does not exist for no items, or where both readings gave one answer throughout', () => {
        expect(cohensKappa([])).toBeNull();
        expect(cohensKappa(pairs(12, 0, 0, 0))).toBeNull();
    });
});

describe('checkSeedLabels', () => {
    const FIRST = '2027-01-04';
    const LATER = '2027-01-11';
    const label = (tripleId: string, n: number, over: Partial<SeedLabel> = {}): SeedLabel => ({
        tripleId,
        round: 1,
        labellerId: 'operator',
        labelledOn: FIRST,
        contextRelevant: n % 2 ? 'yes' : 'no',
        answerFaithful: n % 3 ? 'no' : 'yes',
        answerRelevant: n % 4 ? 'yes' : 'no',
        ...over,
    });
    const first = triples.map((t, n) => label(t.id, n));
    const second = triples.flatMap((t, n) => (t.overlap ? [label(t.id, n, { round: 2, labelledOn: LATER })] : []));
    const file = (labels: SeedLabel[], over: Partial<SeedLabels> = {}): SeedLabels => ({
        version: 1,
        corpus: 'seed',
        triplesHash: triplesHash(committed),
        rubric: { version: 1, acceptedBy: 'operator', acceptedOn: FIRST },
        labels,
        ...over,
    });
    const problemsOf = (raw: unknown) => [...new Set(checkSeedLabels(committed, raw).problems.map((p) => p.problem))];

    it('accepts a whole first round and a second a week later, and recomputes every figure', () => {
        const r = checkSeedLabels(committed, file([...first, ...second]));
        expect(r.problems).toEqual([]);
        expect(r.ok).toBe(true);
        expect(r.agreementBasis).toBe('one-labeller-twice');
        for (const q of LABEL_QUESTIONS) {
            expect(r.figures![q].yes + r.figures![q].no).toBe(TRIPLES);
            expect(r.figures![q]).toMatchObject({ comparedTwice: OVERLAP_TRIPLES, agreed: OVERLAP_TRIPLES, kappa: 1 });
        }
    });

    it('says two people where a second person read the overlap, who need not wait', () => {
        const r = checkSeedLabels(committed, file([...first, ...second.map((l) => ({ ...l, labellerId: 'reviewer', labelledOn: FIRST }))]));
        expect(r.ok).toBe(true);
        expect(r.agreementBasis).toBe('two-labellers');
    });

    it('refuses one person reading again before the week is out', () => {
        const early = `2027-01-${String(4 + SECOND_ROUND_DAYS - 1).padStart(2, '0')}`;
        expect(problemsOf(file([...first, ...second.map((l) => ({ ...l, labelledOn: early }))]))).toEqual(['SECOND_ROUND_TOO_SOON']);
    });

    it('refuses labels about another version of the triples', () => {
        expect(problemsOf(file([...first, ...second], { triplesHash: `sha256:${'0'.repeat(64)}` }))).toEqual(['OTHER_TRIPLES']);
    });

    it('refuses an unknown triple, one read twice in a round, and a second reading outside the overlap', () => {
        const outside = triples.find((t) => !t.overlap)!;
        const extra = [label('t-000000000000', 1), first[0], label(outside.id, 1, { round: 2, labelledOn: LATER })];
        expect(problemsOf(file([...first, ...second, ...extra]))).toEqual(['UNKNOWN_TRIPLE', 'LABELLED_TWICE_IN_A_ROUND', 'SECOND_ROUND_OUTSIDE_OVERLAP']);
    });

    it('refuses an overlap not read twice', () => {
        expect(problemsOf(file([...first, ...second.slice(1)]))).toEqual(['OVERLAP_INCOMPLETE']);
        expect(problemsOf(file(first))).toEqual(expect.arrayContaining(['OVERLAP_INCOMPLETE', 'NO_KAPPA']));
    });

    it('counts "can\'t tell" as no label, so too many of them are too few labels', () => {
        const unsure = first.map((l, n) => (n < TRIPLES - MIN_LABELS_PER_JUDGE + 1 ? { ...l, answerFaithful: 'unsure' as const } : l));
        const r = checkSeedLabels(committed, file([...unsure, ...second]));
        expect(r.problems.map((p) => p.problem)).toEqual(['TOO_FEW_LABELS']);
        expect(r.problems[0].detail).toBe(`answerFaithful: ${MIN_LABELS_PER_JUDGE - 1} Yes or No, ${MIN_LABELS_PER_JUDGE} needed`);
    });

    it('refuses a question nearly every triple answers alike', () => {
        const alike = (l: SeedLabel) => ({ ...l, contextRelevant: 'yes' as const });
        expect(problemsOf(file([...first, ...second].map(alike)))).toEqual(['ONE_SIDED', 'NO_KAPPA']);
    });

    it('refuses a labeller named by anything but a role', () => {
        expect(problemsOf(file([label(triples[0].id, 1, { labellerId: 'someone@example.com' })]))).toEqual(['UNREADABLE']);
    });
});

describe('the command', () => {
    const quiet = () => jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    afterEach(() => jest.restoreAllMocks());

    it('imports nothing while the set is not complete', () => {
        quiet();
        const answers = path.join(mkdtempSync(path.join(tmpdir(), 'ares-')), 'answers.json');
        writeFileSync(
            answers,
            JSON.stringify({
                version: 1,
                corpus: 'seed',
                triplesHash: triplesHash(committed),
                rubric: { version: 1, acceptedBy: 'operator', acceptedOn: '2027-01-04' },
                labels: [{ tripleId: triples[0].id, round: 1, labellerId: 'operator', labelledOn: '2027-01-04', contextRelevant: 'yes', answerFaithful: 'no', answerRelevant: 'yes' }],
            }),
        );
        const labelsFile = path.join(ROOT, LABELS_FILE);
        const stored = () => (existsSync(labelsFile) ? readFileSync(labelsFile, 'utf-8') : null);
        const before = stored();
        expect(main(['--import', answers])).toBe(1);
        expect(stored()).toBe(before);
    });
});
