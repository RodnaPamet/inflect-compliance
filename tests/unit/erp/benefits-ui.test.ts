/**
 * What the benefit screens work out before anything is sent (Inflect Business
 * P24.2): the next step, what a form still needs, and that every code the
 * server answers has words in both languages.
 */
import en from '../../../messages/en.json';
import bg from '../../../messages/bg.json';
import {
    applicationAsks, applicationDraftOf, applicationOf, attemptActs, answersFor, changeAsks, changeDraftOf, changeOf, asksService, benefitPath, codesOf, deadlineOf, detailsBodyOf, detailsDraftOf, EMPTY_APPLICATION, EMPTY_CHILD, EMPTY_NOTE,
    EMPTY_SERVICE, EMPTY_STATEMENTS, fitApplication, NEXT_STEPS, nextDeadlineOf, nextStepOf, noteDraftOf, noteOf, ownMandateOf, PROBLEM_FIX, protocolTypeOf, serviceOf, SERVICE_STATES,
    signersOf, statementsOf, type ChildDraft, type NoteDraft,
} from '@/lib/erp/benefits/benefits-ui';
import {
    APPLICATION_FORMS, CERTIFICATE_DISCARD_CODES, CERTIFICATE_STATUSES, DOCUMENT_KINDS, MANDATE_REVOCATION_CODES, RECORD_CODES, REFUSED_SICK_REASONS, SICK_REASONS, WITHDRAWAL_CODES,
    type DocumentDetails,
} from '@/lib/erp/benefits/contract';
import type { NoiMandateView } from '@/lib/erp/benefits/wire';
import { ATTEMPT_STATUSES } from '@/lib/erp/declarations/contract';
import { NOT_SENT_CODES, RECEIPT_WITHDRAWN_CODES, SIGNING_REFUSED_CODES, UNCERTAIN_CODES } from '@/lib/erp/filing/adapters';

const NOTE: NoteDraft = {
    ...EMPTY_NOTE, number: 'e2026 1234567', reason: 'GENERAL_SICKNESS', issuedOn: '2026-07-06', leaveFrom: '2026-07-06', leaveTo: '2026-07-10', continuation: 'FIRST', logNumber: ' 14 ',
};

describe('the next step of a document', () => {
    const row = (state: Parameters<typeof nextStepOf>[0]['state'], over = {}) => nextStepOf({ state, needsAbsence: false, needsService: false, certificate: null, changeDueOn: null, ...over });
    it('asks for the absence, then the insured service, then the certificate', () => {
        expect(row('TO_PREPARE', { needsAbsence: true, needsService: true })).toBe('LINK_ABSENCE');
        expect(row('TO_PREPARE', { needsService: true })).toBe('STATE_SERVICE');
        expect(row('TO_PREPARE')).toBe('PREPARE');
    });
    it('follows a certificate in preparation', () => {
        expect(row('IN_PREPARATION', { certificate: { status: 'DRAFT' } })).toBe('SUBMIT');
        expect(row('IN_PREPARATION', { certificate: { status: 'PENDING_APPROVAL' } })).toBe('APPROVE');
    });
});

describe('a change after the certificate', () => {
    const settled = { state: 'ACCEPTED' as const, received: true, overdue: false, fileBy: '2026-08-10', changeDueOn: '2026-08-06', changeOverdue: false };
    const note = noteOf(NOTE);
    const d = (note as { value: DocumentDetails }).value;
    it('is the next thing due once the certificate itself is done', () => {
        expect(nextDeadlineOf(settled, '2026-08-04')).toEqual({ on: '2026-08-06', state: 'DUE_SOON', ofChange: true });
        expect(nextDeadlineOf({ ...settled, changeOverdue: true }, '2026-08-07')).toMatchObject({ state: 'LATE', ofChange: true });
        expect(nextDeadlineOf({ ...settled, changeDueOn: null }, '2026-08-04')).toBeNull();
        expect(nextDeadlineOf({ ...settled, state: 'TO_PREPARE', received: false }, '2026-08-04')).toMatchObject({ on: '2026-08-10', ofChange: false });
        expect(nextStepOf({ state: 'ACCEPTED', needsAbsence: false, needsService: false, certificate: null, changeDueOn: '2026-08-06' })).toBe('FILE_CHANGE');
    });
    it('asks for the day, the declaration and the words its kinds need', () => {
        const draft = changeDraftOf([], null, '2026-07-08');
        expect(changeAsks(d, []).offered).toEqual(['INSURED_DIED', 'EMPLOYMENT_ENDED', 'PAID_LEAVE', 'OTHER', 'ACCOUNT_CHANGED']);
        expect(changeOf(draft, d)).toEqual({ need: 'change.KINDS' });
        expect(changeOf({ ...draft, kinds: ['ACCOUNT_CHANGED'] }, d)).toEqual({ need: 'change.NEEDS_DECLARATION' });
        expect(changeOf({ ...draft, kinds: ['OTHER'], since: '2026-07-08' }, d)).toEqual({ need: 'change.OTHER_TEXT' });
        expect(changeOf({ ...draft, kinds: ['INSURED_DIED'], diedOn: '2026-07-09' }, d)).toEqual({ need: 'change.NOT_YET' });
        // What does not go with the kinds chosen is never sent.
        expect(changeOf({ ...draft, kinds: ['INSURED_DIED'], diedOn: '2026-07-07', since: '2026-07-07', other: 'x' }, d)).toMatchObject({ value: { details: { since: null, otherText: null, diedOn: '2026-07-07' } } });
    });
    it('begins with the end of the contract the records already hold', () => {
        expect(changeDraftOf(['EMPLOYMENT_ENDED'], '2026-07-09', '2026-07-08')).toMatchObject({ kinds: ['EMPLOYMENT_ENDED'], since: '2026-07-09' });
    });
});

describe('the deadline of a document', () => {
    const at = (over = {}) => deadlineOf({ state: 'TO_PREPARE', received: false, overdue: false, fileBy: '2026-08-10', ...over }, '2026-08-01');
    it('is late, close or in time only while something is still to file', () => {
        expect(at()).toBe('ON_TIME');
        expect(at({ fileBy: '2026-08-02' })).toBe('DUE_SOON');
        expect(at({ overdue: true })).toBe('LATE');
        expect(at({ overdue: true, state: 'ACCEPTED' })).toBeNull();
        expect(at({ state: 'AWAITING_ANSWER', received: true })).toBeNull();
        expect(at({ state: 'AWAITING_ANSWER', overdue: true })).toBe('LATE');
    });
});

describe('a sick note as typed', () => {
    it('is sent with a clean number and nothing it does not say', () => {
        expect(noteOf(NOTE)).toEqual({
            value: {
                form: 'SICK_NOTE', number: 'E20261234567', reason: 'GENERAL_SICKNESS', issuedOn: '2026-07-06', leaveFrom: '2026-07-06', leaveTo: '2026-07-10', continuation: 'FIRST',
                continuesNumber: null, logNumber: '14',
            },
        });
    });
    it.each([
        ['a reason Inflect prepares nothing for', { reason: 'MATERNITY' }, 'reasonNotOffered'],
        ['a number that is no note', { number: '123' }, 'number'],
        ['days the wrong way round', { leaveTo: '2026-07-01' }, 'leaveOrder'],
        ['no word on first or continuation', { continuation: '' }, 'continuation'],
        ['a note that continues itself', { continuation: 'CONTINUATION', continuesNumber: 'E20261234567' }, 'continuesNumber'],
    ] as const)('stops at %s', (_, over, need) => {
        expect(noteOf({ ...NOTE, ...over })).toEqual({ need });
    });
    it('comes back from the record as it was typed', () => {
        const sent = noteOf(NOTE);
        expect('value' in sent && noteOf(noteDraftOf(sent.value))).toEqual(sent);
    });
});

describe('an application as typed', () => {
    const typed = {
        ...EMPTY_APPLICATION, form: 'ANNEX_2' as const, capacity: '1', leaveReason: '1', leaveFrom: '2026-07-01', leaveTo: '2026-08-14', logNumber: '3', orderNumber: '7', orderSignedOn: '2026-06-30',
        children: [{ ...EMPTY_CHILD, name: 'Ana Petrova', bornOn: '2026-06-10', certificate: '112/2026', certificateOn: '2026-06-12', motherName: 'Mila Petrova' }],
    };
    it('needs the order whole', () => {
        expect(applicationOf({ ...typed, orderSignedOn: '' })).toEqual({ need: 'order' });
        expect(applicationOf(typed)).toMatchObject({ value: { form: 'ANNEX_2', capacity: 1, leaveReason: 1, leaveOrder: { number: '7', signedOn: '2026-06-30' }, children: [{ identifier: null, mother: { fullName: 'Mila Petrova' } }] } });
    });
    it('comes back from the record as it was typed', () => {
        const sent = applicationOf(typed);
        expect('value' in sent && applicationOf(applicationDraftOf(sent.value))).toEqual(sent);
    });
    it('asks for a child with no ЕГН what НОИ knows it by, and no more of one with an ЕГН', () => {
        const child = (over: Partial<ChildDraft>) => applicationOf({ ...typed, children: [{ ...typed.children[0], ...over }] });
        expect(child({ certificateOn: '' })).toEqual({ need: 'birthCertificate' });
        expect(child({ motherName: '' })).toEqual({ need: 'parent' });
        expect(child({ identifier: '7501010010', certificateOn: '', motherName: '' })).toMatchObject({ value: { children: [{ birthCertificate: null, mother: null }] } });
    });
    it('offers only the capacities and leaves that go with the benefit, and drops what no longer fits', () => {
        expect(applicationAsks({ form: 'ANNEX_3', capacity: '2' })).toMatchObject({ capacities: [2, 9], leaveReasons: [3], discharge: true, adoption: false, birthPaper: false });
        expect(applicationAsks({ form: 'ANNEX_8', capacity: '1' })).toMatchObject({ leaveReasons: [], order: false });
        expect(fitApplication({ ...typed, form: 'ANNEX_3' })).toMatchObject({ capacity: '', leaveReason: '' });
        expect(fitApplication({ ...typed, form: 'ANNEX_3', capacity: '2', leaveReason: '' })).toMatchObject({ capacity: '2', leaveReason: '3' });
    });
    it('is refused in words when it is another one', () => {
        expect(applicationOf({ ...typed, form: 'OTHER' })).toEqual({ need: 'formNotOffered' });
    });
});

describe('the insured service', () => {
    it('is asked for where the certificate needs it', () => {
        expect(asksService({ reason: 'GENERAL_SICKNESS' })).toBe(true);
        expect(asksService({ reason: 'WORK_ACCIDENT' })).toBe(false);
        expect(asksService({ form: 'ANNEX_7' })).toBe(true);
    });
    it('is said whole or later', () => {
        expect(serviceOf(EMPTY_SERVICE)).toEqual({ value: null });
        expect(serviceOf({ ...EMPTY_SERVICE, sixMonths: 'MET' })).toEqual({ need: 'serviceStates' });
        expect(serviceOf({ ...EMPTY_SERVICE, sixMonths: 'MET', twelveMonths: 'NOT_REQUIRED' })).toEqual({ need: 'serviceEvidence' });
    });
});

describe('what is said on the certificate only', () => {
    const asks = { insured: false, probation: false, instruction: false };
    it('asks only what the records cannot say, and sends only what was said', () => {
        expect(statementsOf(EMPTY_STATEMENTS, asks)).toEqual({ value: {} });
        expect(statementsOf(EMPTY_STATEMENTS, { ...asks, insured: true })).toEqual({ need: 'insuredThatDay' });
        expect(statementsOf(EMPTY_STATEMENTS, { ...asks, probation: true })).toEqual({ need: 'probationIs' });
        expect(statementsOf(EMPTY_STATEMENTS, { ...asks, instruction: true })).toEqual({ need: 'instruction' });
        expect(statementsOf({ ...EMPTY_STATEMENTS, interrupted: 'NO' }, asks)).toEqual({ value: { interruptedFrom: null } });
    });
});

describe('the declared account', () => {
    const typed = { ...detailsDraftOf(null), address: 'ul. Shipka 1', city: 'Sofia', municipality: 'Sofia', district: 'Sofia', postcode: '1000', insuredCode: '01' };
    it('is left out unless the person declared one', () => {
        expect(detailsBodyOf(typed)).toEqual({ value: expect.not.objectContaining({ account: expect.anything() }) });
        expect(detailsBodyOf({ ...typed, declaring: true })).toEqual({ need: 'account' });
    });
    it('never starts from the one on record', () => {
        const account = { iban: 'BG80BNBG96611020345678', bic: 'BNBGBGSD', bank: 'BNB', declaredOn: '2026-01-05', filedBeforeOn: null };
        const { address, city, municipality, district, postcode, insuredCode } = typed;
        const view = { employmentId: 'e-1', details: { address, city, municipality, district, postcode, insuredCode, phone: null, contactEmail: null, account }, accountMasked: false, version: 2, canChange: true };
        expect(detailsDraftOf(view)).toMatchObject({ address, iban: '', bic: '', bank: '', declaring: false });
    });
});

describe('a filing', () => {
    it('takes an acceptance only after the incoming number', () => {
        expect(answersFor('DISPATCHING')).not.toContain('ACCEPTED');
        expect(answersFor('RECEIVED')).toEqual(['ACCEPTED', 'REJECTED']);
    });
    it('takes nothing once it is answered, and the number first after an unknown result', () => {
        expect(attemptActs('ACCEPTED')).toEqual([]);
        expect(attemptActs('UNKNOWN')[0]).toBe('RECEIPT');
        expect(attemptActs('READY')).not.toContain('RECEIPT');
    });
    it('keeps each code once and knows a protocol by its name', () => {
        expect(codesOf('12\n 14, 12;')).toEqual(['12', '14']);
        expect(protocolTypeOf({ type: '', name: 'P.XML' })).toBe('application/xml');
        expect(protocolTypeOf({ type: 'image/png', name: 'p.png' })).toBeNull();
    });
});

describe('who signs', () => {
    const of = (over: Partial<NoiMandateView>) => ({ state: 'LIVE', signerUserId: 'u-1', signerName: 'Ana', ...over }) as NoiMandateView;
    it('is named by a mandate in force only', () => {
        const all = [of({}), of({ signerUserId: 'u-2', signerName: 'Boris', state: 'REQUESTED' }), of({})];
        expect(signersOf(all)).toEqual(['Ana']);
        expect(ownMandateOf(all, 'u-2')).toBeNull();
        expect(ownMandateOf(all, 'u-1')).not.toBeNull();
    });
});

it('asks the server for one employer and the open ones', () => {
    expect(benefitPath.documents({ bookId: 'b 1', openOnly: true })).toBe('/erp/hr/benefits/documents?bookId=b+1&openOnly=true');
});

type Tree = { [key: string]: string | Tree };
const at = (tree: unknown, path: string) => path.split('.').reduce<unknown>((o, k) => (o as Tree | undefined)?.[k], tree);
const WORDS: Array<[string, readonly string[]]> = [
    ['kind', DOCUMENT_KINDS], ['kindHint', DOCUMENT_KINDS], ['certificates.annex', DOCUMENT_KINDS], ['reason', [...SICK_REASONS, ...REFUSED_SICK_REASONS]],
    ['refusedReason', REFUSED_SICK_REASONS], ['form', [...APPLICATION_FORMS, 'OTHER']], ['record.code', RECORD_CODES], ['withdraw.code', WITHDRAWAL_CODES],
    ['discard.code', CERTIFICATE_DISCARD_CODES], ['certificates.word', [...CERTIFICATE_STATUSES, 'ACCEPTED', 'RETURNED']], ['mandates.code', MANDATE_REVOCATION_CODES],
    ['nextStep', NEXT_STEPS], ['problem', Object.keys(PROBLEM_FIX)], ['fix', Object.values(PROBLEM_FIX)], ['serviceState', SERVICE_STATES],
    ['filing.status', ATTEMPT_STATUSES], ['filing.says', ATTEMPT_STATUSES],
    ['filing.code', [...NOT_SENT_CODES, ...SIGNING_REFUSED_CODES, ...UNCERTAIN_CODES, ...RECEIPT_WITHDRAWN_CODES]],
];
it.each(WORDS)('has words for every %s in both languages', (group, codes) => {
    for (const messages of [en, bg]) {
        for (const code of codes) expect([group, code, typeof at(messages.modules.erp.benefits, `${group}.${code}`)]).toEqual([group, code, 'string']);
    }
});
