/**
 * Starting facts, the pure half (agent memory, D-MEM-12): how a pasted list
 * becomes facts, and that the limits the dialog reads are the ones the store,
 * the member look-up and a learned fact use.
 */
import { MAX_ADDRESSES } from '@/app-layer/services/agent-memory-people';
import {
    AGENT_MEMORY_MAX_PER_WRITE,
    AGENT_MEMORY_MAX_RETENTION_DAYS,
    AddStartingFactsSchema,
    PreviewStartingFactsSchema,
} from '@/app-layer/usecases/agent-memory';
import { REMEMBER_FACT_MAX_CHARS } from '@/lib/agentic/memory/remember-rules';
import {
    STARTING_FACTS_MAX,
    STARTING_FACT_DEFAULT_DAYS,
    STARTING_FACT_MAX_CHARS,
    parseFactLines,
} from '@/lib/agentic/memory/starting-facts';

describe('parseFactLines', () => {
    it.each([
        ['- Reviews run quarterly.', 'Reviews run quarterly.'],
        ['* Reviews run quarterly.', 'Reviews run quarterly.'],
        ['\u2022 Reviews run quarterly.', 'Reviews run quarterly.'],
        ['\u2013 Reviews run quarterly.', 'Reviews run quarterly.'],
        ['1. Reviews run quarterly.', 'Reviews run quarterly.'],
        ['12) Reviews run quarterly.', 'Reviews run quarterly.'],
        ['   -   Reviews run quarterly.   ', 'Reviews run quarterly.'],
        ['\t3.\tПрегледите са на тримесечие.', 'Прегледите са на тримесечие.'],
    ])('takes the list marker off %j', (line, fact) => {
        expect(parseFactLines(line)).toEqual([fact]);
    });

    it.each([
        ['3 suppliers are critical.'],
        ['2026 is the first audit year.'],
        ['24/7 support covers the payroll system.'],
        ['1.5 days is the recovery target.'],
        ['-5 degrees is the alarm level.'],
        ['ISO 27001 - the certificate is in the GRC folder.'],
        ['1000. is not a list marker.'],
    ])('keeps what only looks like a marker: %j', (line) => {
        expect(parseFactLines(line)).toEqual([line]);
    });

    it('takes off one marker, not two', () => {
        expect(parseFactLines('- 3. party risk is reviewed yearly.')).toEqual(['3. party risk is reviewed yearly.']);
    });

    it('splits on every line ending, in order, and drops the byte order mark and blank lines', () => {
        expect(parseFactLines('\uFEFF- One.\r\n\r\n2) Two.\rThree.\n   \n\u2022 Four.\n')).toEqual(['One.', 'Two.', 'Three.', 'Four.']);
    });

    it('a list with nothing in it is no fact', () => {
        for (const raw of ['', '\n\r\n', '\uFEFF', '   \n\t']) expect(parseFactLines(raw)).toEqual([]);
    });

    it('a marker alone is not a fact', () => {
        for (const raw of ['- ', '-', '*', '\u2022', '1. ', '2)', '- One.\n- \n- Two.']) {
            expect({ raw, facts: parseFactLines(raw) }).toEqual({ raw, facts: raw.includes('One') ? ['One.', 'Two.'] : [] });
        }
    });
});

describe('the limits are the store’s own', () => {
    it('one confirm fits one write and one member look-up', () => {
        expect(STARTING_FACTS_MAX).toBe(AGENT_MEMORY_MAX_PER_WRITE);
        expect(STARTING_FACTS_MAX).toBe(MAX_ADDRESSES);
    });

    it('a starting fact is as long as a learned one, and lasts at most what a write may name', () => {
        expect(STARTING_FACT_MAX_CHARS).toBe(REMEMBER_FACT_MAX_CHARS);
        expect(STARTING_FACT_DEFAULT_DAYS).toBe(AGENT_MEMORY_MAX_RETENTION_DAYS);
    });
});

describe('the bodies', () => {
    const facts = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `Fact ${i}.` }));
    const preview = (over: Record<string, unknown> = {}) => ({ category: 'FACT', facts: facts(1), ...over });
    const confirm = (over: Record<string, unknown> = {}) => ({ ...preview(), profileVersion: 1, peopleConfirmed: true, ...over });

    it('takes 1 to 50 facts of one kind', () => {
        expect(PreviewStartingFactsSchema.safeParse(preview()).success).toBe(true);
        expect(PreviewStartingFactsSchema.safeParse(preview({ facts: facts(STARTING_FACTS_MAX) })).success).toBe(true);
        expect(AddStartingFactsSchema.safeParse(confirm()).success).toBe(true);
    });

    it.each([
        ['no fact', { facts: [] }],
        ['51 facts', { facts: facts(STARTING_FACTS_MAX + 1) }],
        ['a kind off the list', { category: 'HEALTH' }],
        ['a member a fact is said to be about', { facts: [{ text: 'x', subjectUserId: 'u-1' }] }],
        ['a guard verdict', { facts: [{ text: 'x', guardVerdict: 'CLEAN' }] }],
        ['a kind of its own on a fact', { facts: [{ text: 'x', category: 'FACT' }] }],
        ['who added it', { addedByUserId: 'u-1' }],
        ['a retention', { retentionDays: 9000 }],
    ])('both refuse %s', (_label, over) => {
        expect(PreviewStartingFactsSchema.safeParse(preview(over)).success).toBe(false);
        expect(AddStartingFactsSchema.safeParse(confirm(over)).success).toBe(false);
    });

    it('a confirm names the version it read, and says nobody is named without an address', () => {
        for (const over of [{ profileVersion: undefined }, { profileVersion: 0 }, { peopleConfirmed: false }, { peopleConfirmed: undefined }]) {
            expect(AddStartingFactsSchema.safeParse(confirm(over)).success).toBe(false);
        }
    });
});
