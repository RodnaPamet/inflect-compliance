/** The rules a company paper is read by (Inflect Business P38). */
import { COMPANY_PAPERS, COMPANY_PAPER_KEYS, companyPaper } from '@/lib/company-papers/catalogue';
import {
    byUrgency,
    daysBetween,
    monthsAfter,
    overdueStep,
    paperCreateKey,
    paperStateOf,
    parsePaperKey,
    readPaperNote,
} from '@/lib/company-papers/standing';

const TODAY = '2027-01-31';

describe('the starter list', () => {
    it('names each paper once, with an act, a link, the day it was read and a period', () => {
        expect(new Set(COMPANY_PAPER_KEYS).size).toBe(COMPANY_PAPERS.length);
        for (const paper of COMPANY_PAPERS) {
            expect(paper.sources.length).toBeGreaterThan(0);
            for (const source of paper.sources) {
                expect(source.act).toMatch(/чл\. \d/);
                expect(new URL(source.url).protocol).toBe('https:');
                expect(source.readOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            }
            expect(paper.renewMonths).toBeGreaterThan(0);
            expect(paper.firstDueDays).toBeGreaterThan(0);
        }
    });

    it('keeps to the workplace, personal data and yearly checks, and owes no authority a filing', () => {
        // The dates owed to НАП, НОИ and НСИ are the filing calendar's alone: two lists of them would disagree.
        const acts = COMPANY_PAPERS.flatMap((p) => p.sources.map((s) => s.act)).join(' ');
        expect(acts).not.toMatch(/данък|ДДС|осигуряване|корпоративно|счетоводството/i);
    });
});

describe('which paper a task is a round of', () => {
    it('reads back the key it writes, and takes no other', () => {
        for (const paper of COMPANY_PAPER_KEYS) expect(parsePaperKey(paperCreateKey(paper, 12))).toEqual({ paper, round: 12 });
        for (const key of [null, undefined, '', 'crm:x', 'company-paper:riskAssessment:0', 'company-paper:riskAssessment:', 'company-paper:unknown:1', 'x company-paper:workRules:1', 'company-paper:workRules:1 x']) {
            expect(parsePaperKey(key)).toBeNull();
        }
        expect(companyPaper('constructor')).toBeNull();
    });
});

describe('whether a paper applies', () => {
    it('needs a reason, and reads anything else as applying', () => {
        expect(readPaperNote({ companyPaper: { version: 'BG/1', standing: 'NOT_APPLICABLE', reason: 'No customers', belowPeople: null } })).toMatchObject({ standing: 'NOT_APPLICABLE', reason: 'No customers' });
        expect(readPaperNote({ companyPaper: { standing: 'NOT_APPLICABLE', reason: null, belowPeople: 50 } })).toMatchObject({ standing: 'NOT_APPLICABLE', belowPeople: 50 });
        for (const metadata of [null, undefined, 'x', [], {}, { companyPaper: null }, { companyPaper: 'NOT_APPLICABLE' }, { companyPaper: { standing: 'NOT_APPLICABLE' } }, { companyPaper: { standing: 'NOT_APPLICABLE', reason: '  ', belowPeople: -1 } }]) {
            expect(readPaperNote(metadata)).toEqual({ version: '', standing: 'APPLIES', reason: null, belowPeople: null });
        }
    });

    it('is overdue once its day has passed, also when it does not apply', () => {
        const at = (dueDay: string | null, standing: 'APPLIES' | 'NOT_APPLICABLE' = 'APPLIES') => paperStateOf({ dueDay, standing }, TODAY);
        expect(at('2027-01-30')).toBe('OVERDUE');
        expect(at(TODAY)).toBe('DUE_SOON');
        expect(at('2027-03-02')).toBe('DUE_SOON');
        expect(at('2027-03-03')).toBe('ON_TIME');
        expect(at('2027-02-01', 'NOT_APPLICABLE')).toBe('NOT_APPLICABLE');
        expect(at('2027-01-30', 'NOT_APPLICABLE')).toBe('OVERDUE');
        expect(at(null)).toBe('NO_DATE');
        expect(paperStateOf(null, TODAY)).toBe('NO_TASK');
    });
});

describe('days', () => {
    it('gives a short month its last day, and counts across a clock change', () => {
        expect(monthsAfter('2027-08-31', 6)).toBe('2028-02-29');
        expect(monthsAfter(TODAY, 12)).toBe('2028-01-31');
        expect(daysBetween('2027-03-27', '2027-03-29')).toBe(2);
        expect(daysBetween('2027-02-01', '2027-01-31')).toBe(-1);
    });

    it('tells an overdue paper after a day, a week and then every 30 days', () => {
        expect([-3, 0, 1, 6, 7, 29, 30, 59, 60, 400].map(overdueStep)).toEqual([null, null, 1, 1, 7, 7, 30, 30, 60, 390]);
    });

    it('puts what is late first, then what nothing would say is late', () => {
        const rows = [
            { state: 'ON_TIME' as const, open: { dueOn: '2027-06-01' } },
            { state: 'NO_TASK' as const, open: null },
            { state: 'OVERDUE' as const, open: { dueOn: '2027-01-02' } },
            { state: 'OVERDUE' as const, open: { dueOn: '2026-12-02' } },
        ];
        expect([...rows].sort(byUrgency).map((r) => r.open?.dueOn ?? r.state)).toEqual(['2026-12-02', '2027-01-02', 'NO_TASK', '2027-06-01']);
    });
});
