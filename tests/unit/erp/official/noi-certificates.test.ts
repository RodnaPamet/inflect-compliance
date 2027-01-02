/**
 * P32.1: НОИ's files of annexes 9 and 10 hold what the certificate says, in the
 * schema НОИ published, for every case the screens can record. Synthetic people.
 */
import { buildAnnex10, buildAnnex9, type BasisTerms, type CertificatePayload, type CertificateSources } from '@/lib/erp/benefits/certificates';
import { buildChangeCertificate, changeProblem, changeSubjectOf, type BenefitChangeDetails } from '@/lib/erp/benefits/changes';
import { APPLICATION_FORMS, needsLeaveOrder, SICK_REASONS, type ApplicationDetails, type ApplicationForm, type ChildDetails, type DocumentDetails, type SickNoteDetails } from '@/lib/erp/benefits/contract';
import { asksAdoption, asksDischarge, capacitiesFor, changeKindsFor, countsFrom, DEATHS, leaveReasonsFor, type Capacity, type ChangeKind } from '@/lib/erp/benefits/noi-codes';
import { EMPTY_EMPLOYER_FILING, type EmployerFilingDetails } from '@/lib/erp/official/employer';
import { SOFTWARE_MAKER_ID } from '@/lib/erp/official/maker';
import { checkNoiCertificate, noiFileName, writeNoiCertificate } from '@/lib/erp/official/noi-certificates';
import { checkOfficialXml } from '@/lib/erp/official/open.server';

const EMPLOYER: EmployerFilingDetails = {
    region: 'София', municipality: 'Столична', city: 'София', postCode: '1000', street: 'ул. Синтетична 1', phone: '02 000 0000', email: 'synthetic@example.test', noiOffice: 21,
    representative: { firstName: 'Синтетична', middleName: 'Тестова', familyName: 'Управителка', position: 'управител' },
};
const ACCOUNT = { iban: 'BG80BNBG96611020345678', bic: 'BNBGBGSF', bank: 'Синтетична банка' };
const TERMS: BasisTerms = {
    id: 'v1', revision: 1, changeKind: 'INITIAL', correctsVersionId: null, effectiveFrom: '2024-01-02', termEndsOn: null, workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540,
    breakMinutes: 60, annualLeaveDays: 20, contractBasis: 'INDEFINITE',
};
const SOURCES: CertificateSources = {
    employer: { title: 'Синтетичен работодател ООД', taxpayerId: '000000000' }, person: { fullName: 'Ана Синтетична Петрова', identifierKind: 'EGN', identifier: '7501010010' },
    details: {
        address: 'ул. Измислена 2', postcode: '1000', city: 'София', municipality: 'Столична', district: 'София-град', phone: null, contactEmail: null, insuredCode: '01',
        account: { ...ACCOUNT, declaredOn: '2026-08-03', filedBeforeOn: null },
    },
    account: ACCOUNT, endIsChange: false, versions: [TERMS], startedOn: '2024-01-02', endedOn: null, relationships: 1, serial: 1,
    service: { sixMonths: 'MET', sixMonthsReachedOn: null, twelveMonths: 'MET', twelveMonthsReachedOn: null, evidenceReference: 'Книжка 1' },
    absence: { from: '2026-07-27', to: '2026-08-07', approved: true }, unpaidThatDay: false, otherNotes: [], presentedOn: '2026-08-03', statements: {},
};
const NOTE: SickNoteDetails = {
    form: 'SICK_NOTE', number: 'E20260000001', reason: 'GENERAL_SICKNESS', issuedOn: '2026-07-31', leaveFrom: '2026-07-27', leaveTo: '2026-08-07', continuation: 'FIRST', continuesNumber: null, logNumber: 'ВХ-1',
};
const CHILD: ChildDetails = {
    fullName: 'Дете Синтетично Петрово', bornOn: '2026-07-19', identifier: null, birthCertificate: { number: '1234', issuedOn: '2026-07-20' },
    mother: { fullName: 'Ана Синтетична Петрова', identifier: '7501010010' }, father: null,
};
const sources = (over: Partial<CertificateSources> = {}): CertificateSources => ({ ...SOURCES, ...over });
function nine(note: Partial<SickNoteDetails> = {}, over: Partial<CertificateSources> = {}): CertificatePayload {
    const n = { ...NOTE, ...note };
    const built = buildAnnex9(n, { id: 'a', number: n.number, from: n.leaveFrom, to: n.leaveTo, issuedOn: n.issuedOn, continuation: n.continuation, continuesNumber: n.continuesNumber }, sources(over));
    expect(built.problems).toEqual([]);
    return built.payload as CertificatePayload;
}
const application = (form: ApplicationForm, capacity: Capacity, leaveReason: number | null, over: Partial<ApplicationDetails> = {}): ApplicationDetails => ({
    form, capacity, leaveReason, leaveFrom: '2026-08-03', leaveTo: '2026-08-14', children: [CHILD], dischargedOn: asksDischarge(form, capacity) ? '2026-07-22' : null,
    adoption: asksAdoption(form, capacity) ? { handedOverOn: '2026-08-03', courtOn: '2026-07-30' } : null,
    leaveOrder: needsLeaveOrder(form) ? { number: 'ЗАП-3', signedOn: '2026-07-31' } : null, logNumber: 'ВХ-2', ...over,
});
function ten(a: ApplicationDetails, over: Partial<CertificateSources> = {}): CertificatePayload {
    const built = buildAnnex10(a, sources(over));
    expect(built.problems).toEqual([]);
    return built.payload as CertificatePayload;
}

const AT = { day: '2026-08-04', time: '10:15:00' };
function written(content: CertificatePayload, recordCode: 'PRESENT' | 'CORRECT' | 'DELETE' = 'PRESENT', employer = EMPLOYER): string {
    expect(checkNoiCertificate({ content, employer })).toEqual({ missing: [], problems: [] });
    const xml = writeNoiCertificate({ content, recordCode, employer, certifiedOn: '2026-08-04' }, AT);
    expect(checkOfficialXml(content.annex === 'ANNEX_9' ? 'NOI_ANNEX_9' : 'NOI_ANNEX_10', xml)).toEqual([]);
    return xml;
}
/** Every value of a field, in the order of the file. */
const all = (xml: string, tag: string): string[] => [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>|<${tag} ?/>`, 'g'))].map((m) => m[1] ?? '');
/** The fields of one part, by their names. */
const within = (xml: string, part: string): string => xml.slice(xml.indexOf(`<${part}>`), xml.indexOf(`</${part}>`));
const day = (xml: string, tag: string) => ['Day', 'Month', 'Year'].map((p) => all(within(xml, tag), p)[0]).join('.');

const everyApplication = APPLICATION_FORMS.flatMap((form) => capacitiesFor(form).flatMap((capacity) => (needsLeaveOrder(form) ? leaveReasonsFor(form, capacity) : [null]).map((r) => application(form, capacity, r))));
const everyPaper: ReadonlyArray<readonly [string, DocumentDetails, CertificatePayload]> = [
    ['a sick note', NOTE, nine()], ['a note for a sick relative', { ...NOTE, reason: 'CARE_OF_RELATIVE' }, nine({ reason: 'CARE_OF_RELATIVE' })],
    ...everyApplication.map((a) => [`${a.form}, capacity ${a.capacity}, leave ${a.leaveReason}`, a, ten(a)] as const),
];

describe('a sick note', () => {
    it('says each thing where НОИ reads it', () => {
        const xml = written(nine());
        expect([all(xml, 'PatientsChartNumber'), all(xml, 'FlagCertificate'), all(xml, 'CodeOperation'), all(xml, 'TypeOfDocument')]).toEqual([['E20260000001'], ['1'], ['0'], ['0']]);
        expect([all(xml, 'NSSI_RO'), all(xml, 'BULSTATKasa'), all(xml, 'Source')]).toEqual([['21'], ['000000000'], [SOFTWARE_MAKER_ID]]);
        expect(all(within(xml, 'SickLeaveMonths'), 'Days')).toEqual(['5', '5']);
        expect([all(xml, 'RiskInsured'), all(xml, 'SixMonthsInsurance'), all(xml, 'BankAccountDeclared'), all(xml, 'FlagBankAccount')]).toEqual([['1'], ['1'], ['0'], ['0']]);
        expect(all(within(xml, 'Certificates'), 'IBAN')[0]).toBe(ACCOUNT.iban);
        expect(day(xml, 'DateIssued')).toBe('31.07.2026');
    });

    it.each(SICK_REASONS)('fits for %s', (reason) => {
        const xml = written(nine({ reason }));
        // НОИ wants one of its two service points answered for every reason: "1" says nothing is missing.
        expect([all(xml, 'SixMonthsInsurance'), all(xml, 'InsuranceRigthsOZM')]).toEqual([['1'], ['9']]);
    });

    it('leaves out an account НОИ has already, and states the day the service is reached', () => {
        const xml = written(nine({}, { account: null, service: { ...SOURCES.service!, sixMonths: 'NOT_MET', sixMonthsReachedOn: '2026-08-05' } }));
        expect([all(xml, 'BankAccountDeclared'), all(xml, 'FlagBankAccount'), all(xml, 'SixMonthsInsurance')]).toEqual([['1'], ['9'], ['0']]);
        expect(day(xml, 'DateOfAchievingInsuranceRigths')).toBe('05.08.2026');
        expect(xml).not.toContain(ACCOUNT.iban);
    });

    it('fits with everything else somebody may state', () => {
        const fixed = { ...TERMS, contractBasis: 'FIXED_TERM' as const, termEndsOn: '2026-12-31' };
        const paidLeave = { from: '2026-08-03', to: '2026-08-04', orderNumber: 'ЗАП-9', orderedOn: '2026-07-31' };
        const xml = written(nine({}, { versions: [fixed], statements: { countIn: 'HOURS', paidLeave, otherCircumstances: 'Друго обстоятелство & „кавички“' } }));
        expect([all(xml, 'EmploymentType'), day(xml, 'EploymentDateExpire')]).toEqual([['1'], '31.12.2026']);
        expect([all(within(xml, 'SickLeaveMonths'), 'Days'), all(within(xml, 'SickLeaveMonths'), 'Hours')]).toEqual([['', ''], ['40', '40']]);
        expect([all(xml, 'LeaveWithPay'), all(within(xml, 'LeaveWithPaySickLeave'), 'Days')]).toEqual([['1'], ['2']]);
        expect(day(written(nine({}, { endedOn: '2026-07-31', absence: { from: '2026-07-27', to: '2026-07-31', approved: true } })), 'InsuranceTerminationDate')).toBe('01.08.2026');
        const unpaid = written(nine({}, { statements: { insuredThatDay: false, interruptedFrom: '2026-07-20' } }));
        expect([all(unpaid, 'RiskInsured'), all(unpaid, 'EmploymentType'), day(unpaid, 'InsuranceStopDate')]).toEqual([['0'], ['9'], '20.07.2026']);
    });

    it('is corrected and deleted under the number it was presented with', () => {
        expect(all(written(nine(), 'CORRECT'), 'CodeOperation')).toEqual(['1']);
        expect(all(written(nine(), 'DELETE'), 'CodeOperation')).toEqual(['2']);
    });
});

describe('an application', () => {
    it.each(everyPaper.filter(([, d]) => d.form !== 'SICK_NOTE'))('fits: %s', (_name, d, content) => {
        const a = d as ApplicationDetails;
        const xml = written(content);
        expect([all(xml, 'RequestEGNType'), all(xml, 'LeavePermissionReason')]).toEqual([[String(a.capacity)], [String(a.leaveReason ?? 0)]]);
        // One of the two services is asked, by the benefit.
        expect([all(xml, 'InsuranceRigthsOZM')[0], all(xml, 'InsuranceRigthsOZM3A')[0]].sort()).toEqual(['1', '9']);
    });

    it('names every child born together, one by an ЕГН and one by a birth certificate', () => {
        const xml = written(ten(application('ANNEX_2', 1, 1, { children: [CHILD, { ...CHILD, fullName: 'Друго Синтетично Петрово', identifier: '7501020018', birthCertificate: null, mother: null }] })));
        expect([all(xml, 'FlagTwins'), all(xml, 'CountTwins'), all(xml, 'ChildFlagEGN')]).toEqual([['1'], ['2'], ['3', '0']]);
    });
});

/** A day inside the paper, and the words and numbers a kind asks for. */
function changed(kind: ChangeKind, d: DocumentDetails): BenefitChangeDetails {
    const subject = changeSubjectOf(d)!;
    return {
        kinds: [kind], since: countsFrom(subject.annex, kind) ? '2026-08-05' : null, diedOn: DEATHS.includes(kind) ? '2026-08-05' : null, otherText: kind === 'OTHER' ? 'Друга промяна' : null,
        paidLeave: kind === 'PAID_LEAVE' ? { from: '2026-08-05', to: '2026-08-06', orderNumber: 'ЗАП-10', orderedOn: '2026-08-04' } : null, logNumber: 'ВХ-7',
    };
}
const aboutChange = (kind: ChangeKind, d: DocumentDetails, held: CertificatePayload) => {
    const c = changed(kind, d);
    expect(changeProblem(c, d, '2026-08-06')).toBeNull();
    return buildChangeCertificate(held, c, { receivedOn: '2026-08-06', account: ACCOUNT, versions: [TERMS] });
};

describe('a change after the certificate', () => {
    it.each(everyPaper)('fits, each kind offered for %s', (_name, d, held) => {
        for (const kind of changeKindsFor(changeSubjectOf(d)!)) {
            const xml = written(aboutChange(kind, d, held));
            expect([kind, all(xml, 'FlagCertificate'), all(xml, 'BankAccountChanged')]).toEqual([kind, ['2'], [kind === 'ACCOUNT_CHANGED' ? '1' : '0']]);
        }
    });

    it('fills in section II alone, and makes one tick', () => {
        const xml = written(aboutChange('EMPLOYMENT_ENDED', NOTE, nine()));
        expect([all(xml, 'RiskInsured'), all(xml, 'BankAccountDeclared'), all(within(xml, 'Certificates'), 'NumberInEmployerRegistry')]).toEqual([['9'], ['9'], ['']]);
        expect([day(xml, 'A2InsuranceTerminationDate'), all(xml, 'A2NumberInEmployerRegistry')]).toEqual(['05.08.2026', ['ВХ-7']]);
        expect(xml).not.toContain(ACCOUNT.iban);
        const a = everyApplication.find((x) => changeKindsFor(changeSubjectOf(x)!).includes('CHILD_IN_NURSERY'))!;
        const ticks = within(written(aboutChange('CHILD_IN_NURSERY', a, ten(a))), 'Certificates2');
        expect([...ticks.matchAll(/<(\w*Flag\w*)>1</g)].map((m) => m[1])).toEqual(['A2ChildFlagKindergarden']);
    });
});

describe('what stops a file', () => {
    const stops = (content: CertificatePayload, employer: EmployerFilingDetails | null = EMPLOYER) => checkNoiCertificate({ content, employer });
    it('is a detail of the employer nobody recorded', () => {
        expect(stops(nine(), null).missing).toEqual(['region', 'city', 'noiOffice', 'familyName', 'position']);
        expect(stops(nine(), EMPTY_EMPLOYER_FILING).missing).toEqual(['region', 'city', 'noiOffice', 'familyName', 'position']);
        expect(stops(nine(), { ...EMPLOYER, noiOffice: null }).missing).toEqual(['noiOffice']);
    });

    it('is a name in Latin letters, one that is too long, or an account abroad', () => {
        const person = (fullName: string) => stops(nine({}, { person: { ...SOURCES.person!, fullName } })).problems;
        expect(person('Ana Synthetic Petrova')).toEqual([{ field: 'personNames', code: 'LETTERS_NOT_ALLOWED' }]);
        expect(person(`Ана ${'Д'.repeat(22)} Петрова`)).toEqual([{ field: 'personNames', code: 'TOO_LONG' }]);
        expect(stops(nine({}, { account: { ...ACCOUNT, iban: 'DE89370400440532013000' } })).problems).toEqual([{ field: 'account', code: 'BAD_VALUE' }]);
        expect(stops(nine({}, { employer: { ...SOURCES.employer, title: 'Synthetic Ltd' } })).problems).toEqual([{ field: 'employerTitle', code: 'LETTERS_NOT_ALLOWED' }]);
        expect(stops(ten(application('ANNEX_2', 1, 1, { children: [{ ...CHILD, fullName: 'Baby Doe Petrova' }] }))).problems).toEqual([{ field: 'childNames', code: 'LETTERS_NOT_ALLOWED' }]);
    });

    it('never repeats in the answer what does not fit', () => {
        expect(JSON.stringify(stops(nine({}, { person: { ...SOURCES.person!, fullName: 'Ana Synthetic Petrova' } })))).not.toContain('Petrova');
    });
});

it('is caught by the published schema when a value is wrong after all', () => {
    const xml = written(nine());
    const codes = (text: string) => checkOfficialXml('NOI_ANNEX_9', text).length;
    expect(codes(xml.replace('<NSSI_RO>21<', '<NSSI_RO>99<'))).toBeGreaterThan(0);
    expect(codes(xml.replace('<CodeOperation>0<', '<CodeOperation>7<'))).toBeGreaterThan(0);
    expect(codes(xml.replace(/<Number>1<\/Number>/, ''))).toBeGreaterThan(0);
});

it('takes the name НОИ asks for', () => {
    expect([noiFileName('ANNEX_9', '2026-08-04', 1), noiFileName('ANNEX_10', '2027-01-02', 12)]).toEqual(['Pril9_04082026_1.xml', 'Pril10_02012027_12.xml']);
});
