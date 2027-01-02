/**
 * Certificates to НОИ, the rules (Inflect Business P24.2): deadlines, the
 * item 9 lines, how notes stand to each other, what stops a certificate and
 * which record comes next.
 */
import { buildAnnex10, buildAnnex9, documentStateOf, isOpenState, keyFieldsOf, namePartsOf, nextRecord, standingOf, type BasisTerms, type CertificateSources, type PastCertificate } from '@/lib/erp/benefits/certificates';
import {
    APPLICATION_FORMS, documentDetailsOf, documentNumberOf, needsSixMonths, normalizeNoteNumber, REFUSED_FORMS, refusalOf, SICK_NOTE_NUMBER, SICK_REASONS,
    type ApplicationDetails, type BenefitDetails, type SickNoteDetails,
} from '@/lib/erp/benefits/contract';
import { certificateDueOn, fileBy, keepUntil, lastCorrectionOn, presentAgainDueOn, refileDueOn } from '@/lib/erp/benefits/deadlines';
import { compareWithOthers, periodLines, wholeHours, type NoteStanding, type PeriodInput } from '@/lib/erp/benefits/periods';
import { sheetRows } from '@/lib/erp/benefits/sheet';

const terms = (over: Partial<BasisTerms> = {}): BasisTerms => ({
    id: 'v1', revision: 1, changeKind: 'INITIAL', correctsVersionId: null, effectiveFrom: '2024-01-02', termEndsOn: null,
    workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, contractBasis: 'INDEFINITE', ...over,
});

describe('when a certificate is due', () => {
    it('counts from the day the paper was handed over, not the day it was issued', () => {
        // Issued 31 July 2026, handed over on 3 August.
        expect(certificateDueOn('2026-08-03')).toBe('2026-09-10');
        expect(certificateDueOn('2026-07-31')).toBe('2026-08-10');
        expect(certificateDueOn('2026-12-31')).toBe('2027-01-10');
    });
    it('keeps the 10th as the legal day and names the working day to file by', () => {
        expect(fileBy('2026-09-10')).toBe('2026-09-10');
        expect(fileBy('2027-01-10')).toBe('2027-01-08');
    });
    it('gives three working days after a return, over a weekend and a holiday', () => {
        expect(refileDueOn('2026-09-10')).toBe('2026-09-15');
        // 22 September is a public holiday.
        expect(refileDueOn('2026-09-18')).toBe('2026-09-24');
    });
    it('knows the last day for a correction and how long the paper is kept', () => {
        expect(lastCorrectionOn('2026-12-28')).toBe('2027-06-30');
        expect(keepUntil('2026-08-03')).toBe('2031-12-31');
        // Presented anew after a deletion: its own day while it stands, then the last one for corrections.
        expect(['2026-09-09', '2026-10-01', '2027-07-01'].map((today) => presentAgainDueOn('2026-09-10', '2026-07-27', today))).toEqual(['2026-09-10', '2027-06-30', '2026-09-10']);
    });
});

describe('what is certified and what is refused by name', () => {
    it('refuses every other reason and annex with a reason', () => {
        expect(refusalOf('MATERNITY')).toBe('ERP_BENEFIT_MATERNITY_NOT_OFFERED');
        expect(refusalOf('REASSIGNMENT')).toBe('ERP_BENEFIT_REASSIGNMENT_NOT_OFFERED');
        expect(refusalOf('ANNEX_11')).toBe('ERP_BENEFIT_SELF_INSURED_NOT_OFFERED');
        for (const form of REFUSED_FORMS) expect(refusalOf(form)).not.toBeNull();
        for (const ok of [...SICK_REASONS, ...APPLICATION_FORMS]) expect(refusalOf(ok)).toBeNull();
    });
    it('reads a note number with spaces and a Cyrillic letter', () => {
        const typed = normalizeNoteNumber(' \u04152026 0000 017 ');
        expect(typed).toBe('E20260000017');
        expect(SICK_NOTE_NUMBER.test(typed)).toBe(true);
        expect(SICK_NOTE_NUMBER.test('E2026000001')).toBe(false);
        expect(SICK_NOTE_NUMBER.test('X20260000017')).toBe(false);
    });
    it('asks no six months of an accident at work', () => {
        expect(SICK_REASONS.filter((r) => !needsSixMonths(r))).toEqual(['WORK_ACCIDENT', 'OCCUPATIONAL_DISEASE']);
    });
});

describe('item 9, month by month', () => {
    const input = (over: Partial<PeriodInput>): PeriodInput => ({
        from: '2026-07-27', to: '2026-08-07', versions: [terms()], endedOn: null, countIn: 'DAYS', continuation: 'FIRST',
        service: { state: 'MET', reachedOn: null }, earlier: [], ...over,
    });
    it('splits by month and counts the days the employer pays too', () => {
        expect(periodLines(input({}))).toEqual([
            { month: '2026-07', from: '2026-07-27', to: '2026-07-31', workingDays: 5, hours: null, dailyHours: 8 },
            { month: '2026-08', from: '2026-08-01', to: '2026-08-07', workingDays: 5, hours: null, dailyHours: 8 },
        ]);
    });
    it('leaves out a public holiday', () => {
        expect(periodLines(input({ from: '2026-09-21', to: '2026-09-23' }))[0].workingDays).toBe(2);
    });
    it('counts in hours for summed time and never in both', () => {
        const [line] = periodLines(input({ to: '2026-07-31', countIn: 'HOURS', versions: [terms({ dailyMinutes: 450 })] }));
        expect(line).toMatchObject({ workingDays: null, hours: 38, dailyHours: 8 });
        expect([wholeHours(89), wholeHours(90)]).toEqual([1, 2]);
    });
    it('gives the shared days of two notes to the earlier one', () => {
        const lines = periodLines(input({ earlier: [{ from: '2026-07-20', to: '2026-07-29' }] }));
        expect(lines.map((l) => [l.from, l.workingDays])).toEqual([['2026-07-27', 2], ['2026-08-01', 5]]);
    });
    it('without six months counts only the employer days of a first note, and what follows the day it is reached', () => {
        const service = { state: 'NOT_MET' as const, reachedOn: '2026-08-05' };
        expect(periodLines(input({ service })).map((l) => l.workingDays)).toEqual([2, 2]);
        expect(periodLines(input({ service, continuation: 'CONTINUATION' })).map((l) => l.workingDays)).toEqual([0, 2]);
        expect(periodLines(input({ from: '2023-12-04', to: '2023-12-08', versions: [terms({ effectiveFrom: '2023-01-03' })], service: { state: 'NOT_MET', reachedOn: null } }))[0].workingDays).toBe(3);
    });
    it('puts the days after the employment ended on a line of their own', () => {
        expect(periodLines(input({ endedOn: '2026-07-29' })).map((l) => [l.from, l.to, l.workingDays, l.dailyHours])).toEqual([
            ['2026-07-27', '2026-07-29', 3, 8], ['2026-07-30', '2026-07-31', 2, null], ['2026-08-01', '2026-08-07', 5, null],
        ]);
    });
    it('splits where the contract changes the daily time', () => {
        const later = terms({ id: 'v2', revision: 2, changeKind: 'AMENDMENT', effectiveFrom: '2026-08-03', dailyMinutes: 240 });
        expect(periodLines(input({ versions: [terms(), later] })).map((l) => [l.from, l.dailyHours])).toEqual([['2026-07-27', 8], ['2026-08-01', 8], ['2026-08-03', 4]]);
    });
});

const note = (id: string, from: string, to: string, over: Partial<NoteStanding> = {}): NoteStanding => ({
    id, number: `E2026000000${id}`, from, to, issuedOn: from, continuation: 'FIRST', continuesNumber: null, ...over,
});

describe('a note against the others', () => {
    const one = note('1', '2026-07-01', '2026-07-10');
    it('says nothing when the paper and the dates agree', () => {
        expect(compareWithOthers(note('2', '2026-07-11', '2026-07-15', { continuation: 'CONTINUATION', continuesNumber: one.number }), [one]).warnings).toEqual([]);
        expect(compareWithOthers(note('2', '2026-08-11', '2026-08-15'), [one]).warnings).toEqual([]);
    });
    it('reports each difference and changes nothing', () => {
        const run = (n: NoteStanding, others = [one]) => compareWithOthers(n, others).warnings;
        const on = { continuation: 'CONTINUATION' as const };
        expect(run(note('2', '2026-07-11', '2026-07-15'))).toEqual(['FIRST_FOLLOWS_PREVIOUS']);
        expect(run(note('2', '2026-07-11', '2026-07-15', { ...on, continuesNumber: 'E20260000099' }))).toEqual(['CONTINUED_NOTE_NOT_RECORDED']);
        expect(run(note('2', '2026-07-14', '2026-07-15', on))).toEqual(['CONTINUATION_AFTER_GAP']);
        expect(run(note('2', '2026-07-11', '2026-07-15', on), [])).toEqual(['CONTINUATION_WITHOUT_PREVIOUS']);
        const middle = note('3', '2026-07-11', '2026-07-12');
        expect(run(note('2', '2026-07-13', '2026-07-15', { ...on, continuesNumber: one.number }), [one, middle])).toEqual(['CONTINUES_ANOTHER_NOTE']);
    });
    it('gives an overlap to the later note only', () => {
        const two = note('2', '2026-07-09', '2026-07-15');
        expect(compareWithOthers(two, [one])).toEqual({ warnings: ['OVERLAPS_EARLIER_NOTE'], earlier: [{ from: one.from, to: one.to }] });
        expect(compareWithOthers(one, [two])).toEqual({ warnings: ['OVERLAPS_LATER_NOTE'], earlier: [] });
    });
});

const NOTE: SickNoteDetails = {
    form: 'SICK_NOTE', number: 'E20260000001', reason: 'GENERAL_SICKNESS', issuedOn: '2026-07-31', leaveFrom: '2026-07-30', leaveTo: '2026-08-05',
    continuation: 'FIRST', continuesNumber: null, logNumber: 'L-1',
};
const DETAILS: BenefitDetails = {
    address: 'Test street 1', postcode: '1000', city: 'Test', municipality: 'Test', district: 'Test', phone: null, contactEmail: null, insuredCode: '01',
    account: { iban: 'BG80BNBG96611020345678', bic: 'BNBGBGSF', bank: 'Test bank', declaredOn: '2026-08-03', filedBeforeOn: null },
};
const SOURCES: CertificateSources = {
    employer: { title: 'Test employer', taxpayerId: '000000000' }, person: { fullName: 'Test Synthetic Person', identifierKind: 'EGN', identifier: '0000000000' },
    details: DETAILS, account: { iban: 'BG80BNBG96611020345678', bic: 'BNBGBGSF', bank: 'Test bank' }, endIsChange: false, versions: [terms()], startedOn: '2024-01-02', endedOn: null, relationships: 1, serial: 1,
    service: { sixMonths: 'MET', sixMonthsReachedOn: null, twelveMonths: 'MET', twelveMonthsReachedOn: null, evidenceReference: 'Book 1' },
    absence: { from: '2026-07-30', to: '2026-08-05', approved: true }, unpaidThatDay: false, otherNotes: [], presentedOn: '2026-08-03', statements: {},
};
const SELF: NoteStanding = { id: 'a', number: NOTE.number, from: NOTE.leaveFrom, to: NOTE.leaveTo, issuedOn: NOTE.issuedOn, continuation: 'FIRST', continuesNumber: null };
const APPLICATION: ApplicationDetails = {
    form: 'ANNEX_5', capacity: 10, leaveReason: 8, leaveFrom: '2026-08-03', leaveTo: '2027-08-02', dischargedOn: null,
    adoption: { handedOverOn: '2026-08-03', courtOn: '2026-07-30' }, leaveOrder: { number: 'O-1', signedOn: '2026-08-01' }, logNumber: 'L-2',
    children: [{ fullName: 'Test Synthetic Child', bornOn: '2026-01-10', identifier: null, birthCertificate: { number: 'B-1', issuedOn: '2026-01-12' }, mother: null, father: null }],
};

describe('building a certificate', () => {
    it('fills annex 9 and leaves no warning on a plain note', () => {
        const built = buildAnnex9(NOTE, SELF, SOURCES);
        expect([built.problems, built.warnings]).toEqual([[], []]);
        expect(built.payload).toMatchObject({ annex: 'ANNEX_9', insuredThatDay: true, relationships: 1, endedFrom: null, account: { bic: 'BNBGBGSF' } });
        expect(built.payload?.lines.map((l) => l.workingDays)).toEqual([2, 3]);
    });
    it('names everything that is missing, and builds nothing', () => {
        const built = buildAnnex9(NOTE, SELF, { ...SOURCES, person: null, details: null, service: null, absence: null, versions: [] });
        expect(built.payload).toBeNull();
        expect(new Set(built.problems)).toEqual(new Set(['NO_CONTRACT_THAT_DAY', 'STATUTORY_RECORD_MISSING', 'BENEFIT_DETAILS_MISSING', 'ABSENCE_NOT_LINKED', 'SERVICE_NOT_STATED']));
    });
    it('asks for an approved absence that covers the note', () => {
        const absence = { from: '2026-07-30', to: '2026-08-05', approved: true };
        const problems = (over: object) => buildAnnex9(NOTE, SELF, { ...SOURCES, absence: { ...absence, ...over } }).problems;
        expect(problems({ approved: false })).toEqual(['ABSENCE_NOT_APPROVED']);
        expect(problems({ to: '2026-08-04' })).toEqual(['ABSENCE_DOES_NOT_COVER']);
        expect(buildAnnex9(NOTE, SELF, { ...SOURCES, absence: { ...absence, to: '2026-08-10' } }).warnings).toEqual(['ABSENCE_DATES_DIFFER']);
    });
    it('asks no more of an absence than the employment that ended inside the note', () => {
        const built = buildAnnex9(NOTE, SELF, { ...SOURCES, endedOn: '2026-07-31', absence: { from: '2026-07-30', to: '2026-07-31', approved: true } });
        expect(built.problems).toEqual([]);
        expect(built.payload?.endedFrom).toBe('2026-08-01');
        expect(buildAnnex9(NOTE, SELF, { ...SOURCES, endedOn: '2026-07-29' }).problems).toContain('BEGINS_AFTER_EMPLOYMENT_ENDED');
        expect(buildAnnex9(NOTE, SELF, { ...SOURCES, endedOn: '2026-10-29' }).payload?.endedFrom).toBeNull();
    });
    it('asks a person what no record says', () => {
        const probation = { ...SOURCES, versions: [terms({ contractBasis: 'PROBATION' })], unpaidThatDay: true };
        expect(buildAnnex9(NOTE, SELF, probation).problems).toEqual(['INSURED_THAT_DAY_NOT_STATED', 'CONTRACT_TERM_NOT_STATED']);
        const built = buildAnnex9(NOTE, SELF, { ...probation, statements: { insuredThatDay: false, probationIs: 'OPEN_ENDED' } });
        expect(built.payload).toMatchObject({ insuredThatDay: false, contract: { basis: 'OPEN_ENDED' } });
    });
    it('carries the account it is given, and waits until the person declared one', () => {
        expect(buildAnnex9(NOTE, SELF, { ...SOURCES, account: null }).payload?.account).toBeNull();
        expect(buildAnnex9(NOTE, SELF, { ...SOURCES, details: { ...DETAILS, account: null } }).problems).toEqual(['ACCOUNT_NOT_DECLARED']);
    });
    it('fills annex 10, and asks for a leave order except where there is none', () => {
        expect(buildAnnex10(APPLICATION, SOURCES).payload).toMatchObject({ annex: 'ANNEX_10', dailyHours: 8 });
        expect(buildAnnex10({ ...APPLICATION, leaveOrder: null }, SOURCES).problems).toEqual(['LEAVE_ORDER_MISSING']);
        expect(buildAnnex10({ ...APPLICATION, form: 'ANNEX_8', capacity: 1, leaveReason: null, adoption: null, leaveOrder: null }, SOURCES).problems).toEqual([]);
    });
    it('waits for what НОИ’s file asks and an older record never said', () => {
        expect(buildAnnex9(NOTE, SELF, { ...SOURCES, details: { ...DETAILS, city: '' } }).problems).toEqual(['TOWN_NOT_STATED']);
        for (const over of [{ capacity: null }, { leaveReason: null }, { adoption: null }]) expect(buildAnnex10({ ...APPLICATION, ...over }, SOURCES).problems).toEqual(['APPLICATION_NOT_CODED']);
        const before = { form: 'ANNEX_5', legalBasis: 'Art. 53', capacity: 'mother', startsOn: '2026-08-03', leaveTo: '2027-08-02', leaveOrder: null, logNumber: 'L-2', child: { fullName: 'Test Child', bornOn: '2026-01-10', identifier: null, order: 1, bornTogether: 1, birthCertificate: 'B-1' } };
        expect(documentDetailsOf(before)).toMatchObject({ capacity: null, leaveReason: null, leaveFrom: '2026-08-03', children: [{ birthCertificate: { number: 'B-1', issuedOn: null } }] });
    });
    it('says when a name was split by guessing', () => {
        const named = (fullName: string) => buildAnnex9(NOTE, SELF, { ...SOURCES, person: { ...SOURCES.person!, fullName } }).warnings;
        expect([named('Test Person'), named('Test Synthetic Person'), named('Test Synthetic Person Other')]).toEqual([['NAME_PARTS_GUESSED'], [], ['NAME_PARTS_GUESSED']]);
        expect(namePartsOf('Test Synthetic Person Other')).toMatchObject({ first: 'Test', middle: 'Synthetic', family: 'Person Other' });
    });
    it('counts the days of a father’s leave, and of no long one', () => {
        const father: ApplicationDetails = { ...APPLICATION, form: 'ANNEX_3', capacity: 2, leaveReason: 3, leaveTo: '2026-08-14', adoption: null, dischargedOn: '2026-08-03' };
        expect(buildAnnex10(father, SOURCES).payload?.lines.map((l) => l.workingDays)).toEqual([10]);
        expect(buildAnnex10({ ...father, dischargedOn: null }, SOURCES).problems).toEqual(['APPLICATION_NOT_CODED']);
        expect(buildAnnex10(APPLICATION, SOURCES).payload?.lines).toEqual([]);
    });
    it('knows a certificate by the fields НОИ does', () => {
        const nine = buildAnnex9(NOTE, SELF, SOURCES).payload!;
        const moved = buildAnnex9({ ...NOTE, leaveTo: '2026-08-04' }, { ...SELF, to: '2026-08-04' }, SOURCES).payload!;
        expect(keyFieldsOf(moved)).toEqual(keyFieldsOf(nine));
        expect(keyFieldsOf(buildAnnex9({ ...NOTE, number: 'E20260000002' }, SELF, SOURCES).payload!)).not.toEqual(keyFieldsOf(nine));
        expect(documentNumberOf(APPLICATION)).toBe('ANNEX_5:2026-08-03');
    });
    it('writes a control sheet in either language with the same items', () => {
        for (const payload of [buildAnnex9(NOTE, SELF, SOURCES).payload!, buildAnnex10(APPLICATION, SOURCES).payload!]) {
            const [bg, en] = [sheetRows(payload, 'PRESENT', 'bg'), sheetRows(payload, 'PRESENT', 'en')];
            expect(bg.map((r) => r.item)).toEqual(en.map((r) => r.item));
            expect(bg.some((r) => r.value === 'BG80BNBG96611020345678')).toBe(true);
        }
        expect(sheetRows(buildAnnex9(NOTE, SELF, SOURCES).payload!, 'PRESENT', 'en').filter((r) => r.item === '9').map((r) => r.value)).toEqual([
            '30.07.2026 - 31.07.2026: 2 working days; daily working time 8 h', '01.08.2026 - 05.08.2026: 3 working days; daily working time 8 h',
        ]);
    });
});

describe('which record comes next', () => {
    const past = (over: Partial<PastCertificate>): PastCertificate => ({ recordCode: 'PRESENT', status: 'APPROVED', result: 'ACCEPTED', keyHash: 'k', contentHash: 'c', ...over });
    const same = { keyHash: 'k', contentHash: 'c' };
    it.each([
        ['nothing filed', 'RECORDED', [], same, 'PRESENT', 'FIRST'],
        ['a draft open', 'RECORDED', [past({ status: 'DRAFT', result: 'PENDING' })], same, null, 'NOT_ANSWERED'],
        ['a discarded draft', 'RECORDED', [past({ status: 'DISCARDED', result: 'PENDING' })], same, 'PRESENT', 'FIRST'],
        ['returned, never accepted', 'RECORDED', [past({ result: 'RETURNED' })], same, 'PRESENT', 'RETURNED'],
        ['accepted and unchanged', 'RECORDED', [past({})], same, null, 'NOTHING_CHANGED'],
        ['accepted, an ordinary field wrong', 'RECORDED', [past({})], { keyHash: 'k', contentHash: 'd' }, 'CORRECT', 'CONTENT_CHANGED'],
        ['accepted, a key field wrong', 'RECORDED', [past({})], { keyHash: 'x', contentHash: 'd' }, 'DELETE', 'KEY_FIELD_CHANGED'],
        ['deleted, to be presented anew', 'RECORDED', [past({}), past({ recordCode: 'DELETE' })], same, 'PRESENT', 'DELETED'],
        ['annulled after it was filed', 'ANNULLED', [past({})], null, 'DELETE', 'WITHDRAWN'],
        ['annulled and never filed', 'ANNULLED', [], null, null, 'NEVER_FILED'],
        ['under appeal', 'ON_HOLD', [], same, null, 'ON_HOLD'],
        ['a deletion returned', 'RECORDED', [past({}), past({ recordCode: 'DELETE', result: 'RETURNED' })], same, 'DELETE', 'CHANGE_RETURNED'],
    ] as const)('%s', (_name, status, list, wanted, code, why) => {
        expect(nextRecord(status, list, wanted)).toEqual({ code, why });
    });
    it('holds only what НОИ accepted and did not delete', () => {
        expect(standingOf([past({}), past({ recordCode: 'CORRECT', result: 'RETURNED' })])).toMatchObject({ recordCode: 'PRESENT' });
        expect(standingOf([past({}), past({ recordCode: 'DELETE' })])).toBeNull();
    });
    it.each([
        ['ON_HOLD', 'ON_HOLD', [], false],
        ['TO_PREPARE', 'RECORDED', [], false],
        ['IN_PREPARATION', 'RECORDED', [past({ status: 'PENDING_APPROVAL', result: 'PENDING' })], false],
        ['TO_FILE', 'RECORDED', [past({ result: 'PENDING' })], false],
        ['AWAITING_ANSWER', 'RECORDED', [past({ result: 'PENDING' })], true],
        ['RETURNED', 'RECORDED', [past({ result: 'RETURNED' })], false],
        ['TO_PREPARE', 'RECORDED', [past({}), past({ recordCode: 'DELETE' })], false],
        ['TO_DELETE', 'ANNULLED', [past({})], false],
        ['ACCEPTED', 'RECORDED', [past({})], false],
        ['CLOSED', 'CANCELLED', [], false],
        ['CLOSED', 'ANNULLED', [past({}), past({ recordCode: 'DELETE' })], false],
    ] as const)('says %s for a document %s', (state, status, list, attempted) => {
        expect(documentStateOf(status, list.map((c) => ({ ...c, attempted })))).toBe(state);
        expect(isOpenState(state)).toBe(state !== 'ACCEPTED' && state !== 'CLOSED');
    });
});
