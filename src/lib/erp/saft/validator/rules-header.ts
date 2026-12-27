/** The header says who, what kind and which period: each must be what was asked for. */
import { quote } from './findings';
import { monthEnd } from './expected';
import type { Period } from './expected';
import { isEik } from './identity';
import type { SaftNode } from './records';
import type { RuleContext } from './rules-context';

const LETTER = { MONTHLY: 'M', ANNUAL: 'A', ON_DEMAND: 'D' } as const;
export const KIND_NAME = { MONTHLY: 'monthly', ANNUAL: 'annual', ON_DEMAND: 'on demand' } as const;
const NOT_SEPARATE = new Set(['1', '2', '5']);

/** The days the selection covers, or null when its months are not months. */
function selected(selection: SaftNode): Period | null {
    const from = selection.value('SelectionStartDate');
    const to = selection.value('SelectionEndDate');
    if (from !== null && to !== null) return { from: from.trim(), to: to.trim() };
    const [first, firstYear, last, lastYear] = ['PeriodStart', 'PeriodStartYear', 'PeriodEnd', 'PeriodEndYear'].map((name) => Number(selection.value(name)));
    const month = (value: number) => value >= 1 && value <= 12;
    const year = (value: number) => value >= 1000 && value <= 9999;
    if (!month(first) || !month(last) || !year(firstYear) || !year(lastYear)) return null;
    const two = (value: number) => String(value).padStart(2, '0');
    return { from: `${firstYear}-${two(first)}-01`, to: `${lastYear}-${two(last)}-${two(monthEnd(lastYear, last))}` };
}

function checkTaxpayer(header: SaftNode, context: RuleContext): void {
    const number = header.child('Company')?.child('RegistrationNumber');
    if (!number) return;
    if (!/^[0-9]+$/.test(number.text)) {
        context.error(number, 'HEADER_EIK', 'The ЕИК in the header must be digits only, without BG.');
    } else if (number.text !== context.taxpayerId) {
        context.error(number, 'HEADER_EIK', 'The ЕИК in the header is not the one of the company this file is for.');
    } else if (number.text.length !== 9) {
        context.doubt(number, 'DOUBT_EIK_LENGTH', 'The ЕИК in the header does not have nine digits. A file for a branch number is not described in the published rules.');
    } else if (!isEik(number.text)) {
        context.doubt(number, 'DOUBT_EIK_CHECK_DIGIT', 'The check digit of the ЕИК in the header is wrong.');
    }
}

function checkComment(header: SaftNode, context: RuleContext): void {
    const comment = header.child('HeaderComment');
    const text = comment?.text.trim() ?? '';
    if (!comment || text === '') return;
    const wanted = LETTER[context.kind];
    if (text === wanted) return;
    if (context.kind !== 'ON_DEMAND' && text === (context.kind === 'ANNUAL' ? 'А' : 'М')) {
        context.doubt(comment, 'DOUBT_HEADER_COMMENT_CYRILLIC', `HeaderComment is written with a Cyrillic letter. It should be the Latin ${wanted}.`);
    } else {
        context.error(comment, 'HEADER_COMMENT', `HeaderComment is ${quote(text)}; the ${KIND_NAME[context.kind]} file says ${wanted}.`);
    }
}

function checkContact(company: SaftNode, context: RuleContext): void {
    const filled = (contact: SaftNode, name: string) => contact.all(name).some((one) => one.text.trim() !== '');
    const complete = company.all('Contact').some((one) => (one.value('ContactPerson', 'LastName') ?? '').trim() !== '' && filled(one, 'Telephone') && filled(one, 'Email'));
    if (!complete) context.error(company, 'HEADER_CONTACT', 'The company needs a contact with a person, a telephone and an e-mail address.');
}

function checkOwnership(ownership: SaftNode, context: RuleContext): void {
    const group = ownership.value('IsPartOfGroup') ?? '';
    const parents = ownership.children.filter((one) => one.name.startsWith('Ultimate') || one.name === 'CountryForeign');
    const real = parents.find((one) => one.text !== '00');
    if (NOT_SEPARATE.has(group) && real) {
        context.error(real, 'HEADER_OWNERSHIP', `With IsPartOfGroup ${group} every element about the parent company holds 00.`);
    } else if (!NOT_SEPARATE.has(group) && !real) {
        context.error(ownership, 'HEADER_OWNERSHIP', `With IsPartOfGroup ${group} the parent company must be named, but every element holds 00.`);
    }
}

export function checkHeader(header: SaftNode, context: RuleContext): void {
    checkTaxpayer(header, context);
    checkComment(header, context);
    const version = header.child('AuditFileVersion');
    if (version && version.text.trim() !== '1.0.3') {
        context.error(version, 'HEADER_FILE_VERSION', `AuditFileVersion is ${quote(version.text)}; the format in force is 1.0.3.`);
    }
    const selection = header.child('SelectionCriteria');
    const period = selection && selected(selection);
    if (selection && (!period || period.from !== context.period.from || period.to !== context.period.to)) {
        const found = period ? `${period.from} to ${period.to}` : 'not a period';
        context.error(selection, 'HEADER_PERIOD', `The period in the header is ${found}; this file is for ${context.period.from} to ${context.period.to}.`);
    }
    for (const name of ['SegmentIndex', 'TotalSegmentsInsequence']) {
        const segment = header.child(name);
        if (segment && Number(segment.text) === 0) context.error(segment, 'HEADER_SEGMENT', `${name} must be greater than 0 when it is given.`);
    }
    const company = header.child('Company');
    if (company) checkContact(company, context);
    const ownership = header.child('Ownership');
    if (ownership) checkOwnership(ownership, context);
}
