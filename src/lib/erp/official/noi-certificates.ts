/**
 * НОИ's files of annexes 9 and 10 (`Pril9.xsd`, `Pril10.xsd`, Inflect Business
 * P32.1). Pure: an approved certificate goes in; the file's text comes out, or
 * what nobody recorded, or what does not fit.
 *
 * The schemas ask for every element, empty when it does not apply. Which value
 * means "not chosen" (0 or 9), and how the fields depend on each other, is in
 * the workbook beside them (`Pril_1_Format_Kontrol_Nomecl_03_2024.xls`), and
 * is held here. One certificate goes in one file. A certificate of a change
 * fills in section II alone, and may be presented more than once.
 *
 * Left out, with the value the workbook gives for "not stated": an insurance
 * fund, self-insured persons, a move to lighter work, a breach of the
 * treatment regime (`Anketa`), the child of a maternity sick note, and an
 * account in a foreign bank, which needs the bank's document inside the file.
 */
import { namePartsOf, type Annex10, type Annex9, type CertificatePayload, type CertifiedAccount, type CountedLeave, type ServiceAsked } from '@/lib/erp/benefits/certificates';
import type { ChildDetails, ParentDetails, RecordCode } from '@/lib/erp/benefits/contract';
import { ANNEX_10_FLAGS, FORM_CODES, leaveTakenReason, type ChangeKind } from '@/lib/erp/benefits/noi-codes';
import type { PeriodLine } from '@/lib/erp/benefits/periods';
import { isValidEgn } from '@/lib/erp/hr/identifiers';
import type { OfficialFileProblem } from '@/app-layer/usecases/erp/hr/official-files';
import { CYRILLIC_NAME, CYRILLIC_TEXT, NOI_OFFICES, type EmployerFilingDetails } from './employer';
import { SOFTWARE_MAKER_ID } from './maker';
import { branch, dayParts, leaf, xmlDocument, type XmlNode } from './xml';

export interface CertificateToWrite {
    readonly content: CertificatePayload;
    readonly recordCode: RecordCode;
    readonly employer: EmployerFilingDetails | null;
    /** The day somebody approved it. */
    readonly certifiedOn: string;
}
/** When the file is written, in the employer's own time. */
export interface WrittenAt {
    readonly day: string;
    /** HH:MM:SS. */
    readonly time: string;
}

export interface CertificateFileCheck {
    /** Details nobody recorded, by the names of `DETAIL_FIELDS`. */
    readonly missing: readonly string[];
    readonly problems: readonly OfficialFileProblem[];
}

const OPERATION: Readonly<Record<RecordCode, number>> = { PRESENT: 0, CORRECT: 1, DELETE: 2 };
/** The certificate says what is so on the day of the risk, or what changed since. */
const SECTION = { FACTS: 1, CHANGES: 2 } as const;
const NOT_CHOSEN = 9;
const IDENTIFIER = { EGN: 0, OTHER: 2, NONE: 3 } as const;
const BULGARIAN_IBAN = /^BG\d{2}[A-Z]{4}[A-Z0-9]{14}$/;

/** НОИ takes the name `Pril9_ddmmyyyy_n.xml`, n counting the files of one day. */
export const noiFileName = (annex: CertificatePayload['annex'], day: string, number: number): string =>
    `${annex === 'ANNEX_9' ? 'Pril9' : 'Pril10'}_${day.split('-').reverse().join('')}_${number}.xml`;

// ─── What does not fit ─────────────────────────────────────────────────────

export function checkNoiCertificate({ content: c, employer }: Pick<CertificateToWrite, 'content' | 'employer'>): CertificateFileCheck {
    const problems: OfficialFileProblem[] = [];
    // The field alone: whose name it is stays on the certificate.
    const say = (field: string, code: string) => problems.push({ field, code });
    const nameFits = (fullName: string, field: string) => {
        const n = namePartsOf(fullName);
        if (!CYRILLIC_NAME.test(fullName)) say(field, 'LETTERS_NOT_ALLOWED');
        else if (n.first.length > 21 || n.middle.length > 21 || n.family.length > 42) say(field, 'TOO_LONG');
    };
    const textFits = (value: string, max: number, field: string) => {
        if (!CYRILLIC_TEXT.test(value)) say(field, 'LETTERS_NOT_ALLOWED');
        else if (value.length > max) say(field, 'TOO_LONG');
    };
    const accountFits = (a: CertifiedAccount | null) => {
        if (a && !BULGARIAN_IBAN.test(a.iban)) say('account', 'BAD_VALUE');
    };
    textFits(c.employer.title, 200, 'employerTitle');
    nameFits(c.person.fullName, 'personNames');
    for (const [value, max] of [[c.person.district, 30], [c.person.municipality, 30], [c.person.city, 50], [c.person.address, 100]] as const) textFits(value, max, 'personAddress');
    accountFits(c.account);
    if (c.endedFrom !== null && c.interruptedFrom !== null) say('interruptedFrom', 'BAD_VALUE');
    if (c.interruptedFrom !== null && c.insuredThatDay) say('interruptedFrom', 'BAD_VALUE');
    if (c.lines.some((l) => l.dailyHours !== null && (l.dailyHours < 1 || l.dailyHours > 8)) || (c.annex === 'ANNEX_10' && (c.dailyHours < 1 || c.dailyHours > 8))) {
        say('dailyHours', 'BAD_VALUE');
    }
    if (c.annex === 'ANNEX_10') {
        for (const child of c.children) {
            nameFits(child.fullName, 'childNames');
            for (const parent of [child.mother, child.father]) if (parent) nameFits(parent.fullName, 'parentNames');
        }
    }
    if (c.change) accountFits(c.change.account);
    const missing: string[] = [];
    if (!employer) missing.push('region', 'city', 'noiOffice', 'familyName', 'position');
    else {
        for (const f of ['region', 'city'] as const) if (employer[f] === '') missing.push(f);
        if (employer.noiOffice === null) missing.push('noiOffice');
        for (const f of ['familyName', 'position'] as const) if (employer.representative[f] === '') missing.push(f);
    }
    return { missing, problems };
}

// ─── The parts both annexes share ──────────────────────────────────────────

const none = (names: readonly string[]): XmlNode[] => names.map((n) => leaf(n, ''));
const noDay = (name: string): XmlNode => dayParts(name, null);
const tick = (name: string, on: boolean): XmlNode => leaf(name, on ? 1 : 0);

const names = (fullName: string): XmlNode[] => {
    const n = namePartsOf(fullName);
    return [leaf('FirstName', n.first), leaf('SurName', n.middle), leaf('FamilyName', n.family)];
};

const office = (e: EmployerFilingDetails): XmlNode =>
    branch('NSSI_RO_All', [leaf('NSSI_RO', e.noiOffice ?? ''), leaf('NSSI_RO_Name', e.noiOffice === null ? '' : NOI_OFFICES[e.noiOffice - 1])]);

const insurer = (c: CertificatePayload, e: EmployerFilingDetails): XmlNode =>
    branch('Insurer', [
        // The employer stands in the first number; the second is for a member of a fund.
        leaf('FlagKasa', 0), leaf('BULSTATKasa', c.employer.taxpayerId), leaf('BulName', c.employer.title), leaf('BULSTAT', ''),
        branch('BulAddressFull', [
            leaf('BulRegion', e.region), leaf('BulSubRegion', e.municipality), leaf('BulCity', e.city), leaf('BulPostalCode', e.postCode), leaf('BulAddress', e.street),
            leaf('BulPhone', e.phone), leaf('BulCellPhoneNumber', ''), leaf('BulEMail', e.email),
        ]),
    ]);

const insured = (c: CertificatePayload, asked: readonly XmlNode[]): XmlNode =>
    branch('Insured', [
        ...names(c.person.fullName), leaf('EGN', c.person.identifier), leaf('FlagEGN', c.person.identifierKind === 'EGN' ? IDENTIFIER.EGN : IDENTIFIER.OTHER), ...asked,
        branch('InsuredAddress', [
            leaf('EGNRegion', c.person.district), leaf('EGNSubRegion', c.person.municipality), leaf('EGNCity', c.person.city), leaf('EGNPostalCode', c.person.postcode),
            leaf('EGNAddress', c.person.address), leaf('EGNPhone', c.person.phone ?? ''), leaf('EGNCellPhoneNumber', ''), leaf('EGNEMail', c.person.contactEmail ?? ''),
        ]),
    ]);

const MONTH_TAGS = ['SickNumber', 'Month', 'Year', 'FromDay', 'ToDay'];
const monthOf = (l: { readonly from: string; readonly to: string }, i: number): XmlNode[] => [
    leaf('SickNumber', i + 1), leaf('Month', Number(l.from.slice(5, 7))), leaf('Year', l.from.slice(0, 4)), leaf('FromDay', Number(l.from.slice(8))), leaf('ToDay', Number(l.to.slice(8))),
];
const sickMonths = (lines: readonly PeriodLine[]): XmlNode =>
    branch('SickLeaveMonths', lines.length === 0
        ? [branch('BSickLeave', none([...MONTH_TAGS, 'Days', 'Hours', 'PersonalLegalWorkHours']))]
        : lines.map((l, i) => branch('BSickLeave', [
            ...monthOf(l, i), leaf('Days', l.workingDays ?? ''), leaf('Hours', l.hours ?? ''), leaf('PersonalLegalWorkHours', l.dailyHours ?? ''),
        ])));
const leaveMonths = (name: string, leave: CountedLeave | null): XmlNode =>
    branch(name, leave === null
        ? [branch('Months', none([...MONTH_TAGS, 'Days']))]
        : leave.lines.map((l, i) => branch('Months', [...monthOf(l, i), leaf('Days', l.workingDays)])));

/** 1 says the service is there, 0 that it is not; the day it is reached is told only then. */
function service(flag: string, day: string, asked: ServiceAsked | null, within: { readonly from: string; readonly to: string } | null): XmlNode[] {
    if (asked === null || within === null) return [leaf(flag, NOT_CHOSEN), noDay(day)];
    const reached = asked.state === 'NOT_MET' && asked.reachedOn !== null && asked.reachedOn >= within.from && asked.reachedOn <= within.to ? asked.reachedOn : null;
    return [leaf(flag, asked.state === 'NOT_MET' ? 0 : 1), dayParts(day, reached)];
}

// Each takes null for a section nobody filled in: every element stays, empty or "not chosen".
const contract = (c: CertificatePayload | null): XmlNode[] => [
    leaf('RiskInsured', c === null ? NOT_CHOSEN : c.insuredThatDay ? 1 : 0), leaf('EmploymentType', !c?.insuredThatDay ? NOT_CHOSEN : c.contract.basis === 'FIXED_TERM' ? 1 : 0),
    dayParts('EploymentDateExpire', c?.insuredThatDay ? c.contract.endsOn : null),
];
const standing = (c: CertificatePayload | null): XmlNode[] => [
    leaf('TypeOfInsured', c?.insuredCode ?? 0), leaf('EGNBulCountTOI', c?.relationships ?? ''), leaf('DocNumber', c?.serial ?? ''),
    dayParts('InsuranceTerminationDate', c?.endedFrom ?? null), dayParts('InsuranceStopDate', c?.interruptedFrom ?? null),
];
const other = (text: string | null): XmlNode[] => [tick('FlagOtherCircumstances', text !== null), leaf('OtherCircumstances', text ?? ''), noDay('DateOtherCircumstances')];
const noForeignBank = (name: string): XmlNode => branch(name, [...none(['IBAN', 'BIC', 'BankName']), leaf('BankCountryCode', 0), ...none(['DocName', 'DocData'])]);

/** Section I ends the same way: the employee's own paper, and the account when it is declared with it. */
const declared = (c: CertificatePayload | null): XmlNode[] => [
    leaf('NumberInEmployerRegistry', c?.received.logNumber ?? ''), dayParts('DateInEmployerRegistry', c?.received.presentedOn ?? null),
    // 0 declares an account with this certificate; 1 says НОИ has it already.
    leaf('BankAccountDeclared', c === null ? NOT_CHOSEN : c.account ? 0 : 1), leaf('FlagBankAccount', c?.account ? 0 : NOT_CHOSEN), leaf('IBAN', c?.account?.iban ?? ''), noForeignBank('otherBankData'),
];
/** Section II too. */
const declaredLater = (c: CertificatePayload): XmlNode[] => {
    const { received, account } = c.change ?? { received: null, account: null };
    return [
        leaf('A2NumberInEmployerRegistry', received?.logNumber ?? ''), dayParts('A2DateInEmployerRegistry', received?.presentedOn ?? null),
        tick('BankAccountChanged', account !== null), leaf('FlagBankAccountChanged', account ? 0 : NOT_CHOSEN), leaf('IBAN_Changed', account?.iban ?? ''), noForeignBank('otherBankData_Changed'),
    ];
};

// ─── Annex 9 ───────────────────────────────────────────────────────────────

const noChild: XmlNode = branch('ChildData', [
    branch('BChildData', [
        branch('BChildDataClass', [
            ...none(['ChildFirstName', 'ChildSurName', 'ChildFamilyName']), noDay('ChildBirthDate'), leaf('ChildEGN', ''), leaf('ChildFlagEGN', NOT_CHOSEN), birthPaper(null),
        ]),
    ]),
    leaf('FlagTwins', NOT_CHOSEN), leaf('CountTwins', ''),
    ...['ChildFlagAlive', 'ChildFlagAdopted', 'ChildFlagKindergarden', 'ChildFlagMotherhood', 'ChildFlagStepFamily', 'FlagMissingParentsRights', 'FlagRestrictedParentsRights', 'FlagStepParent', 'ChildFlagStepFamilyStopped']
        .map((n) => leaf(n, 0)),
]);

function factsOf9(c: Annex9 | null): XmlNode {
    const paidLeave = c?.paidLeave ?? null;
    return branch('Certificates', [
        ...contract(c), leaf('SelfEmploymentType', NOT_CHOSEN), noDay('SelfEmploymentDateExpire'),
        ...service('SixMonthsInsurance', 'DateOfAchievingInsuranceRigths', c?.sixMonths ?? null, c?.note ?? null), leaf('InsuranceRigthsOZM', NOT_CHOSEN), noDay('DateOfAchievingInsuranceRigthsOZM'),
        ...standing(c), sickMonths(c?.lines ?? []),
        leaf('FlagJobTransfer', 0),
        branch('JobTransfer', [
            noDay('DateOfJobTransfer'), noDay('DateOfJobTransferEnd'), leaf('OrderNumberOfJobTransfer', ''), noDay('DateOfJobTransfer2'),
            leaf('Salary_Begin', 0), leaf('SalaryMeasureForJobTransfered', NOT_CHOSEN), leaf('SalaryForJobTransfered', ''),
            leaf('Salary_End', 0), leaf('SalaryMeasureForJobTransferedEnd', NOT_CHOSEN), leaf('SalaryForJobTransferedEnd', ''),
        ]),
        leaf('Anketa', 0), branch('AnketaSickLeave', [branch('Months', none([...MONTH_TAGS, 'Days', 'Hours']))]), leaf('OrderNumberAnketa', ''), noDay('DateAnketa'), leaf('AnketaCode', ''),
        tick('LeaveWithPay', paidLeave !== null), leaveMonths('LeaveWithPaySickLeave', paidLeave), leaf('OrderLeaveWithPay', paidLeave?.orderNumber ?? ''), dayParts('DateOrderLeaveWithPay', paidLeave?.orderedOn ?? null),
        leaf('ChildDataFlag', 0), noChild, ...other(c?.otherCircumstances ?? null), ...declared(c),
    ]);
}

function changesOf9(c: Annex9): XmlNode {
    const has = (k: ChangeKind) => c.change?.kinds.includes(k) ?? false;
    const since = c.change?.since ?? null;
    const diedOn = c.change?.diedOn ?? null;
    const leave = c.change?.paidLeave ?? null;
    return branch('CertificateChanges', [
        tick('InsuredIsDead', has('INSURED_DIED')), dayParts('InsuredDateDead', has('INSURED_DIED') ? diedOn : null),
        dayParts('A2InsuranceTerminationDate', has('EMPLOYMENT_ENDED') ? since : null),
        tick('A2LeaveWithPay', leave !== null), leaveMonths('A2LeaveWithPaySickLeave', leave), leaf('A2OrderLeaveWithPay', leave?.orderNumber ?? ''), dayParts('A2DateOrderLeaveWithPay', leave?.orderedOn ?? null),
        leaf('ChildFlagAlive2', 0), noDay('ChildDeathDate'), noDay('TerminationDateFromDeclaration'),
        ...['A2ChildFlagAdopted', 'A2ChildFlagKindergarden', 'A2ChildFlagMotherhood', 'A2ChildFlagStepFamily', 'A2FlagMissingParentsRights', 'A2FlagRestrictedParentsRights', 'A2FlagStepParent', 'A2ChildFlagStepFamilyStopped']
            .map((n) => leaf(n, 0)),
        tick('FamilyMemberIsDead', has('RELATIVE_DIED')), dayParts('FamilyMemberDateDead', has('RELATIVE_DIED') ? diedOn : null),
        tick('A2FlagOtherCircumstances', has('OTHER')), leaf('A2OtherCircumstances', c.change?.otherText ?? ''), dayParts('A2DateOtherCircumstances', has('OTHER') ? since : null),
        ...declaredLater(c),
    ]);
}

// ─── Annex 10 ──────────────────────────────────────────────────────────────

const flagOf = (identifier: string | null, none: number): number => (identifier === null ? none : isValidEgn(identifier) ? IDENTIFIER.EGN : IDENTIFIER.OTHER);

function parent(name: string, p: ParentDetails | null): XmlNode {
    return branch(name, [...(p ? names(p.fullName) : none(['FirstName', 'SurName', 'FamilyName'])), leaf('EGN', p?.identifier ?? ''), leaf('FlagEGN', p ? flagOf(p.identifier, IDENTIFIER.NONE) : NOT_CHOSEN)]);
}
function birthPaper(c: ChildDetails | null): XmlNode {
    return branch('ChildBirthDoc', [
        leaf('ChildBirthDocNumber', c?.birthCertificate?.number ?? ''), dayParts('ChildBirthDocDate', c?.birthCertificate?.issuedOn ?? null),
        parent('MotherData', c?.mother ?? null), parent('FatherData', c?.father ?? null),
    ]);
}

function childOf(c: ChildDetails, mayHaveNone: boolean): XmlNode {
    const n = namePartsOf(c.fullName);
    return branch('BChildDataClass', [
        leaf('ChildFirstName', n.first), leaf('ChildSurName', n.middle), leaf('ChildFamilyName', n.family), dayParts('ChildBirthDate', c.bornOn),
        leaf('ChildEGN', c.identifier ?? ''), leaf('ChildFlagEGN', flagOf(c.identifier, mayHaveNone ? NOT_CHOSEN : IDENTIFIER.NONE)), leaf('ChildNumber', ''), birthPaper(c),
    ]);
}

function factsOf10(c: Annex10 | null): XmlNode {
    const a = c?.application ?? null;
    const granted = a !== null && a.leaveReason !== null ? a : null;
    // One of the two is asked, by the benefit; the other is "not about this case".
    const [twelve, six] = c === null ? [null, null] : c.sixMonths.state === 'NOT_REQUIRED' ? [c.twelveMonths, null] : [null, c.sixMonths];
    return branch('Certificates1', [
        leaf('LeavePermission', a === null ? NOT_CHOSEN : granted ? 1 : 0), leaf('LeavePermissionReason', granted?.leaveReason ?? 0),
        leaf('OrderNumber', granted?.leaveOrder?.number ?? ''), dayParts('OrderDate', granted?.leaveOrder?.signedOn ?? null),
        dayParts('LeaveStartDate', granted?.from ?? null), dayParts('LeaveEndDate', granted?.to ?? null),
        ...contract(c),
        ...service('InsuranceRigthsOZM', 'DateOfAchievingInsuranceRigthsOZM', twelve, a),
        ...service('InsuranceRigthsOZM3A', 'DateOfAchievingInsuranceRigthsOZM3A', six, a),
        ...standing(c), leaf('LegalWorkHours', c?.dailyHours ?? ''),
        dayParts('DateChildOutOfHospital', a?.dischargedOn ?? null), dayParts('ChildDateAdoption', a?.adoption?.handedOverOn ?? null), dayParts('ChildDateAdoptionCourt', a?.adoption?.courtOn ?? null),
        sickMonths(c?.lines ?? []), ...other(c?.otherCircumstances ?? null), ...declared(c),
    ]);
}

/** The flags of section II, in the schema's own order. */
const FLAGS_IN_ORDER: readonly ChangeKind[] = [
    'CHILD_GIVEN_FOR_ADOPTION', 'CHILD_IN_STATE_CARE', 'CHILD_IN_NURSERY', 'CHILD_IN_SCHOOL', 'ADOPTION_ENDED', 'CHILD_PLACED', 'CHILD_IN_PROGRAMME', 'PARENTAL_RIGHTS_LOST',
    'PARENTAL_RIGHTS_LIMITED', 'EMPLOYMENT_ENDED', 'WORK_STARTED', 'AGREED_BIRTH_LEAVE', 'AGREED_ADOPTION_LEAVE', 'AGREED_CHILDCARE_LEAVE', 'MOTHER_INSURANCE_ENDED', 'GUARDIANSHIP_ENDED',
    'PLACEMENT_ENDED', 'MARRIAGE_ENDED', 'NOT_ONE_HOUSEHOLD', 'LEAVE_ENDED', 'LEAVE_TAKEN',
];

function changesOf10(c: Annex10): XmlNode {
    const has = (k: ChangeKind) => c.change?.kinds.includes(k) ?? false;
    const a = c.application;
    const reasonOf = (k: ChangeKind): XmlNode[] => {
        if (k === 'LEAVE_ENDED') return [leaf('A2LeavePermissionReason', has(k) ? (a.leaveReason ?? 0) : 0)];
        return k === 'LEAVE_TAKEN' ? [leaf('A2LeavePermissionReasonWork', has(k) ? (leaveTakenReason(a.form, a.capacity) ?? 0) : 0)] : [];
    };
    return branch('Certificates2', [
        tick('ChildFlagAlive', has('CHILD_DIED')), dayParts('ChildDeathDate', c.change?.diedOn ?? null), dayParts('TerminationDateFromDeclaration', c.change?.since ?? null),
        ...FLAGS_IN_ORDER.flatMap((k) => [tick(ANNEX_10_FLAGS[k]?.tag ?? k, has(k)), ...reasonOf(k)]),
        tick('A2FlagOtherCircumstances', has('OTHER')), leaf('A2OtherCircumstances', c.change?.otherText ?? ''), ...declaredLater(c),
    ]);
}

// ─── The file ──────────────────────────────────────────────────────────────

/** Call it once `checkNoiCertificate` finds nothing. */
export function writeNoiCertificate({ content: c, recordCode, employer: e, certifiedOn }: CertificateToWrite, at: WrittenAt): string {
    if (e === null) throw new TypeError('the employer details are missing');
    const section = leaf('FlagCertificate', c.change ? SECTION.CHANGES : SECTION.FACTS);
    const signed: XmlNode[] = [
        branch('Representative', [
            leaf('FirstName', e.representative.firstName), leaf('SurName', e.representative.middleName), leaf('FamilyName', e.representative.familyName),
            leaf('Position', e.representative.position), leaf('City', e.city),
        ]),
        dayParts('DateCertificate', certifiedOn), leaf('DateSaved', at.day.split('-').reverse().join('-')), leaf('TimeSaved', at.time),
    ];
    const first: XmlNode[] = [leaf('Number', 1), leaf('CodeOperation', OPERATION[recordCode])];
    const nine = c.annex === 'ANNEX_9';
    const document = nine
        ? branch('NumberPril9', [
            ...first, leaf('PatientsChartNumber', c.note.number), dayParts('DateIssued', c.note.issuedOn), dayParts('SickLeaveStartDate', c.note.from), dayParts('SickLeaveEndDate', c.note.to),
            insured(c, []), section, factsOf9(c.change ? null : c), changesOf9(c), ...signed,
        ])
        : branch('NumberPril10', [
            ...first, leaf('NumberOfApplication', FORM_CODES[c.application.form].application), leaf('TypeOfBenefit', FORM_CODES[c.application.form].benefit), dayParts('DateFromRequest', c.application.from),
            insured(c, [leaf('RequestEGNType', c.application.capacity)]), branch('ChildData', c.children.map((x) => childOf(x, c.application.form === 'ANNEX_3'))),
            tick('FlagTwins', c.children.length > 1), leaf('CountTwins', c.children.length > 1 ? c.children.length : ''), section, factsOf10(c.change ? null : c), changesOf10(c), ...signed,
        ]);
    return xmlDocument(
        branch(nine ? 'BPril9' : 'BPril10_ZD', [
            leaf('FlagDelegated', 0), leaf('TypeOfDocument', nine ? 0 : 1), office(e), insurer(c, e), branch('DocList', [document]),
            leaf('Exported', 1), dayParts('DateExport', at.day), leaf('Source', SOFTWARE_MAKER_ID),
        ]),
        'utf-8',
    );
}
