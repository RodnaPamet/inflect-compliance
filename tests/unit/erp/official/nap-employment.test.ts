/** НАП's employment record as a file (Inflect Business P32.2): every kind of row, by the published schema and the appendix's own rules. */
import { END_REASONS, endReasonCitation, endReasonsFor, isServiceTime, REGISTER_BASES } from '@/lib/erp/hr/register-codes';
import { filedKeyOf, NO_REGISTER_DETAILS, personNamesOf, type RegisterFacts, type RegisterRecord } from '@/lib/erp/hr/register-record';
import { checkEmploymentRecord, employmentFileName, writeEmploymentRecord } from '@/lib/erp/official/nap-employment';
import { checkOfficialXml } from '@/lib/erp/official/open.server';

const contract = {
    revision: 1, signedOn: '2026-09-01', effectiveFrom: '2026-09-07', positionTitle: 'Счетоводител', occupationCode: '24112001', contractBasis: 'INDEFINITE' as const,
    termEndsOn: null, workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, annualLeaveDays: 20, baseSalary: '1850.00', salaryCurrency: 'EUR',
};
const facts: RegisterFacts = {
    details: NO_REGISTER_DETAILS, contractSignedOn: '2026-09-01', startOn: '2026-09-07', basis: '001', activityCode: '6201', workplaceCode: '68134', hoursBasis: 'DAY', filed: null,
};
const hire: RegisterRecord = {
    format: 'inflect-etz-prepared/2', rules: 'BG_EETZ_2025/1', recordKind: 'INITIAL', eventKind: 'HIRE', employer: { taxpayerId: '123456789', legalName: 'Примерно дружество' },
    person: { statutoryName: 'Иван Петров Георгиев', identifierKind: 'EGN', personalIdentifier: '8507150017' }, employmentNumber: 'E-0001',
    occurredOn: '2026-09-01', effectiveOn: '2026-09-07', contract, terminationGround: null, answersProtocol: null, facts,
};
const end = { reasonCode: '002', usedLeaveDays: 5, serviceTime: '000108', otherTime: null, compensation222On: null, compensation106On: null };
const ended: RegisterRecord = {
    ...hire, eventKind: 'TERMINATION', contract: null, terminationGround: 'MUTUAL_AGREEMENT', occurredOn: '2026-10-14', effectiveOn: '2026-10-14', answersProtocol: 'P-1',
    facts: { ...facts, activityCode: null, workplaceCode: null, hoursBasis: null, details: { ...NO_REGISTER_DETAILS, end } },
};
const withFacts = (r: RegisterRecord, over: Partial<RegisterFacts>): RegisterRecord => ({ ...r, facts: { ...(r.facts as RegisterFacts), ...over } });
const value = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, 'g'))].map((m) => m[1]);
const written = (r: RegisterRecord) => {
    const xml = writeEmploymentRecord(r);
    expect(checkOfficialXml('NAP_EMPLOYMENT_RECORD', xml)).toEqual([]);
    return xml;
};
const fieldsOf = (r: RegisterRecord) => checkEmploymentRecord(r).problems.map((p) => p.field);

describe('the record of a contract', () => {
    it('states the terms and the day work starts, and the schema takes it', () => {
        const xml = written(hire);
        expect(employmentFileName('123456789')).toBe('ETZ123456789.XML');
        expect({
            eik: value(xml, 'eik'), kind: value(xml, 'documenttype'), code: value(xml, 'codecorrection'), egntype: value(xml, 'egntype'), start: value(xml, 'begindate'),
            salary: value(xml, 'salary'), hours: [value(xml, 'codehours'), value(xml, 'workinghours')], leave: value(xml, 'vacationdays'), garnishment: value(xml, 'commcode'),
        }).toEqual({
            eik: ['123456789'], kind: ['1'], code: ['0'], egntype: ['0'], start: ['2026-09-07'], salary: ['1850.00'], hours: [['1'], ['8']], leave: ['20'], garnishment: [],
        });
        expect(value(xml, 'changedate')).toEqual([]);
    });

    it('turns pay agreed in lev into euro by the fixed rate', () => {
        expect(value(written({ ...hire, contract: { ...contract, baseSalary: '1955.83', salaryCurrency: 'BGN' } }), 'salary')).toEqual(['1000.00']);
    });

    it('names every detail nobody recorded', () => {
        const bare = withFacts({ ...hire, person: { ...hire.person, statutoryName: 'Ана Мария Петрова Иванова' } }, { basis: null, activityCode: null, workplaceCode: null, hoursBasis: null });
        expect(checkEmploymentRecord(bare).missing).toEqual(['registerBasis', 'personNames', 'activityCode', 'workplaceCode', 'hoursBasis']);
        expect(() => writeEmploymentRecord(bare)).toThrow('not whole');
    });

    it.each([
        ['a ground only a change has', { basis: '021' }, {}, ['contracttype']],
        ['the repealed ground', { basis: '007' }, {}, ['contracttype']],
        ['a term in a contract without one', { basis: '001' }, { termEndsOn: '2027-01-31' }, ['termdate']],
        ['a fixed term that is not stated', { basis: '002' }, {}, ['termdate']],
        ['a settlement in a posting abroad', { basis: '017' }, {}, ['codeekatte']],
        ['hours that are not whole', {}, { dailyMinutes: 450 }, ['workinghours']],
        ['a day longer than the field takes', {}, { dailyMinutes: 600 }, ['workinghours']],
        ['a start before the contract', { startOn: '2026-08-31' }, {}, ['begindate']],
    ])('refuses %s', (_what, over, terms, fields) => {
        expect(fieldsOf(withFacts({ ...hire, contract: { ...contract, ...terms } }, over))).toEqual(fields);
    });

    it('counts a week agreed as a week', () => {
        const r = withFacts({ ...hire, contract: { ...contract, dailyMinutes: 450, workDays: [1, 2, 3, 4] } }, { hoursBasis: 'WEEK' });
        expect(value(written(r), 'workinghours')).toEqual(['30']);
    });

    it('lets the schema refuse an identifier of the wrong length', () => {
        const xml = writeEmploymentRecord({ ...hire, person: { ...hire.person, personalIdentifier: '850715001' } });
        expect(checkOfficialXml('NAP_EMPLOYMENT_RECORD', xml).map((f) => [f.path.split('/').pop(), f.code])).toEqual([['egn', 'BAD_VALUE']]);
    });
});

describe('the record of a change', () => {
    const amended: RegisterRecord = withFacts(
        { ...hire, eventKind: 'AMENDMENT', contract: { ...contract, revision: 2, signedOn: '2026-10-01', effectiveFrom: '2026-10-05', baseSalary: '2000.00' }, occurredOn: '2026-10-01', effectiveOn: '2026-10-05' },
        { basis: '019' },
    );
    it('keeps the contract’s own day and states when the change was agreed and holds', () => {
        const xml = written(amended);
        expect([value(xml, 'documenttype'), value(xml, 'contractdate'), value(xml, 'changedate'), value(xml, 'entrydate'), value(xml, 'contracttype')])
            .toEqual([['2'], ['2026-09-01'], ['2026-10-01'], ['2026-10-05'], ['019']]);
    });
    it('states a posting abroad without a settlement', () => {
        expect(value(written(withFacts(amended, { basis: '018', workplaceCode: '00000' })), 'codeekatte')).toEqual(['00000']);
    });
});

describe('the record of an end', () => {
    it('states a person who left in the middle of a month, and leaves the terms out', () => {
        const xml = written(ended);
        expect([value(xml, 'documenttype'), value(xml, 'enddate'), value(xml, 'endreason'), value(xml, 'usedvacation'), value(xml, 'experience'), value(xml, 'noexperience')])
            .toEqual([['3'], ['2026-10-14'], ['002'], ['5'], ['000108'], []]);
        expect([value(xml, 'salary'), value(xml, 'begindate'), value(xml, 'codehours')]).toEqual([[], [], []]);
    });
    it('needs the ground, the leave used and the service', () => {
        expect(checkEmploymentRecord(withFacts(ended, { details: NO_REGISTER_DETAILS })).missing).toEqual(['endReason', 'usedLeaveDays', 'serviceTime']);
    });
    it('refuses a reason that is not the ground recorded, and a ground only a change has', () => {
        const wrong = (over: object) => withFacts(ended, { details: { ...NO_REGISTER_DETAILS, end: { ...end, ...over } } });
        expect(fieldsOf(wrong({ reasonCode: '048' }))).toEqual(['endreason']);
        expect(fieldsOf(wrong({ serviceTime: '001231' }))).toEqual(['experience']);
        expect(fieldsOf(withFacts(ended, { basis: '019' }))).toEqual(['contracttype']);
    });
    it('states time that is not service only when there is some', () => {
        const other = (otherTime: string) => written(withFacts(ended, { details: { ...NO_REGISTER_DETAILS, end: { ...end, otherTime } } }));
        expect([value(other('000000'), 'noexperience'), value(other('000003'), 'noexperience')]).toEqual([[], ['000003']]);
    });
});

describe('a record that replaces one the register holds', () => {
    const filed = filedKeyOf(hire);
    it('corrects it by code 1 while its key stands', () => {
        const xml = written({ ...withFacts(hire, { filed, startOn: '2026-09-09' }), recordKind: 'CORRECTION' });
        expect([value(xml, 'codecorrection'), value(xml, 'begindate')]).toEqual([['1'], ['2026-09-09']]);
    });
    it('deletes it and files anew once a part of the key changes, in that order', () => {
        const xml = written({ ...withFacts(hire, { filed, contractSignedOn: '2026-09-02' }), contract: { ...contract, signedOn: '2026-09-02' }, recordKind: 'CORRECTION' });
        expect([value(xml, 'codecorrection'), value(xml, 'contractdate'), value(xml, 'salary')]).toEqual([['2', '0'], ['2026-09-01', '2026-09-02'], ['1850.00']]);
    });
    it('corrects a name or the day of an end by code 1, because neither is a key', () => {
        const renamed = written({ ...withFacts(hire, { filed }), person: { ...hire.person, statutoryName: 'Иван Петров Георгиев-Тодоров' }, recordKind: 'CORRECTION' });
        expect([value(renamed, 'codecorrection'), value(renamed, 'thirdname')]).toEqual([['1'], ['Георгиев-Тодоров']]);
        const later = written({ ...withFacts(ended, { filed: filedKeyOf(ended) }), effectiveOn: '2026-10-15', recordKind: 'CORRECTION' });
        expect([value(later, 'codecorrection'), value(later, 'enddate')]).toEqual([['1'], ['2026-10-15']]);
    });
    it('names the end as it was filed in the deletion of an end', () => {
        const xml = written({ ...withFacts(ended, { filed: filedKeyOf(ended), contractSignedOn: '2026-09-02' }), effectiveOn: '2026-10-15', recordKind: 'CORRECTION' });
        expect([value(xml, 'codecorrection'), value(xml, 'contractdate'), value(xml, 'enddate')]).toEqual([['2', '0'], ['2026-09-01', '2026-09-02'], ['2026-10-14', '2026-10-15']]);
    });
    it('is not written when what was filed is unknown, or from a record prepared before the file existed', () => {
        expect(checkEmploymentRecord(withFacts(hire, { filed: 'UNKNOWN' })).obstacle).toBe('FILED_RECORD_UNKNOWN');
        expect(checkEmploymentRecord({ ...hire, format: 'inflect-etz-prepared/1', facts: undefined }).obstacle).toBe('RECORD_WITHOUT_FACTS');
    });
});

describe('the codes', () => {
    it('are the ordinance’s: 20 grounds, 64 reasons, each at its own number', () => {
        expect(REGISTER_BASES).toHaveLength(20);
        expect(END_REASONS).toHaveLength(64);
        const cited = (code: string) => endReasonCitation(END_REASONS[Number(code) - 1].article);
        expect([cited('001'), cited('018'), cited('039'), cited('048'), cited('056'), cited('059'), cited('062'), cited('064')]).toEqual([
            'чл. 71, ал. 1 КТ', 'чл. 327, ал. 1, т. 3а КТ', 'чл. 328, ал. 1, т. 10в КТ', 'чл. 330, ал. 2, т. 6 КТ', 'чл. 337 КТ',
            'чл. 19а, ал. 3 от Закона за администрацията', 'чл. 340а, ал. 5, т. 3 от Закона за съдебната власт', null,
        ]);
    });
    it('offer only the reasons the recorded ground can mean', () => {
        expect(endReasonsFor('DISCIPLINARY').map((r) => r.code)).toEqual(['048']);
        expect(endReasonsFor('OTHER_STATUTORY')).toHaveLength(64);
    });
    it('take a length of service as years, months and days', () => {
        expect(['000000', '051130', '991100'].every(isServiceTime)).toBe(true);
        expect(['001200', '000031', '12345', '0001021'].some(isServiceTime)).toBe(false);
    });
    it('divide a name of two or three words, and need a person for any other', () => {
        expect(personNamesOf(null, 'Иван  Петров Георгиев')).toEqual({ first: 'Иван', middle: 'Петров', family: 'Георгиев' });
        expect(personNamesOf(null, 'John Smith')).toEqual({ first: 'John', middle: null, family: 'Smith' });
        expect(personNamesOf(null, 'Ана Мария Петрова Иванова')).toBeNull();
        expect(personNamesOf({ first: 'Ана Мария', middle: 'Петрова', family: 'Иванова' }, 'Ана Мария Петрова Иванова')).toMatchObject({ first: 'Ана Мария' });
        expect(personNamesOf({ first: 'Ана', middle: null, family: 'Друга' }, 'Ана Мария Петрова Иванова')).toBeNull();
    });
});
