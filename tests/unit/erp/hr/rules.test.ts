/**
 * The pure rules of ERP's employment records (Inflect Business P22): register
 * deadlines, identifiers, contract versions, the submission steps, the start
 * gate and the prepared record.
 */
import { deadlineState, nextWorkingDay, registerClockStartsOn, registerDeadline, remediationDeadline } from '@/lib/erp/hr/deadlines';
import {
    isValidEgn,
    isValidIban,
    isValidLnch,
    isValidPersonalIdentifier,
    maskTail,
    normalizeIban,
    normalizePersonalIdentifier,
} from '@/lib/erp/hr/identifiers';
import {
    isPublicHoliday,
    isScheduledDay,
    isoWeekDay,
    liveVersions,
    scheduledDaysIn,
    versionInForce,
    type ContractTerms,
} from '@/lib/erp/hr/contracts';
import { correctionsOf } from '@/app-layer/usecases/erp/hr/register-terms';
import { nextSubmission, startBlocker, submissionIsOpen, submissionStepAllowed, type SubmissionStatus } from '@/lib/erp/hr/submissions';
import {
    isSalaryText,
    registerRecordProblems,
    REGISTER_RECORD_FORMAT,
    type RegisterRecord,
} from '@/lib/erp/hr/register-record';

const terms = (over: Partial<ContractTerms> = {}): ContractTerms => ({
    id: 'v1',
    revision: 1,
    changeKind: 'INITIAL',
    correctsVersionId: null,
    effectiveFrom: '2026-01-05',
    termEndsOn: null,
    workDays: [1, 2, 3, 4, 5],
    dailyMinutes: 480,
    startMinute: 540,
    breakMinutes: 60,
    annualLeaveDays: 20,
    ...over,
});

describe('register deadlines', () => {
    it("counts НАП's own examples", () => {
        // Wednesday 8 July 2026: the third day is a Saturday, so Monday 13 July.
        expect(registerDeadline('AMENDMENT', '2026-07-08')).toBe('2026-07-13');
        // Seven days from 15 July is Wednesday 22 July.
        expect(registerDeadline('TERMINATION', '2026-07-15')).toBe('2026-07-22');
    });

    it('counts a termination from the last day, and a contract from its conclusion', () => {
        const event = { occurredOn: '2026-07-01', effectiveOn: '2026-07-15' };
        expect(registerDeadline('TERMINATION', registerClockStartsOn('TERMINATION', event))).toBe('2026-07-22');
        expect(registerClockStartsOn('HIRE', event)).toBe('2026-07-01');
        expect(registerClockStartsOn('AMENDMENT', event)).toBe('2026-07-01');
    });

    it('counts from the day after, and moves only the last day off a weekend or holiday', () => {
        expect(registerDeadline('HIRE', '2026-07-06')).toBe('2026-07-09');
        // The weekend inside the seven days is counted.
        expect(registerDeadline('TERMINATION', '2026-07-10')).toBe('2026-07-17');
        // Thursday 24 December: Christmas runs to Saturday 26, which carries to Monday 28.
        expect(registerDeadline('HIRE', '2026-12-21')).toBe('2026-12-29');
        expect(nextWorkingDay('2026-12-30')).toBe('2026-12-30');
    });

    it('gives a refusal three days from its protocol', () => {
        expect(remediationDeadline('2026-07-08')).toBe('2026-07-13');
    });

    it('says when a deadline is close and when it has passed', () => {
        expect(deadlineState('2026-07-13', '2026-07-10')).toBe('ON_TIME');
        expect(deadlineState('2026-07-13', '2026-07-12')).toBe('DUE_SOON');
        expect(deadlineState('2026-07-13', '2026-07-13')).toBe('DUE_SOON');
        expect(deadlineState('2026-07-13', '2026-07-14')).toBe('LATE');
    });
});

describe('identifiers', () => {
    /** A synthetic ЕГН for a birth date part, with the check digit worked out. */
    const egn = (nine: string) => {
        const sum = [2, 4, 8, 5, 10, 9, 7, 3, 6].reduce((n, w, i) => n + w * Number(nine[i]), 0);
        return nine + String((sum % 11) % 10);
    };

    it('takes a well-formed ЕГН of any century and refuses a wrong digit or day', () => {
        for (const nine of ['850101000', '044229123', '852128456']) {
            expect(isValidEgn(egn(nine))).toBe(true);
        }
        const good = egn('850101000');
        const wrong = good.slice(0, 9) + String((Number(good[9]) + 1) % 10);
        expect(isValidEgn(wrong)).toBe(false);
        expect(isValidEgn(egn('850230000'))).toBe(false);
        expect(isValidEgn(egn('851301000'))).toBe(false);
        expect(isValidEgn(egn('850001000'))).toBe(false);
        expect(isValidEgn('85010100')).toBe(false);
    });

    it('takes a ЛНЧ by its own check digit and a service number by its shape', () => {
        const nine = '100000000';
        expect(isValidLnch(`${nine}1`)).toBe(true);
        expect(isValidLnch(`${nine}2`)).toBe(false);
        expect(isValidPersonalIdentifier('NAP_SERVICE_NUMBER', '1234567890')).toBe(true);
        expect(isValidPersonalIdentifier('NAP_SERVICE_NUMBER', '123456789')).toBe(false);
        expect(isValidPersonalIdentifier('EGN', `${nine}2`)).toBe(false);
        expect(isValidPersonalIdentifier('LNCH', `${nine}1`)).toBe(true);
    });

    it('checks an IBAN and keeps only its tail for a mask', () => {
        const iban = normalizeIban('bg80 bnbg 9661 1020 3456 78');
        expect(iban).toBe('BG80BNBG96611020345678');
        expect(isValidIban(iban)).toBe(true);
        expect(isValidIban('BG81BNBG96611020345678')).toBe(false);
        expect(isValidIban('BG80BNBG9661102034567')).toBe(false);
        expect(isValidIban('not an iban')).toBe(false);
        expect(maskTail(iban)).toBe('••••5678');
        expect(normalizePersonalIdentifier(' 12 34 ')).toBe('1234');
    });
});

describe('contract versions', () => {
    it('reads the version in force, and never one that was corrected', () => {
        const v1 = terms();
        const v2 = terms({ id: 'v2', revision: 2, changeKind: 'AMENDMENT', effectiveFrom: '2026-03-01', dailyMinutes: 240 });
        const v3 = terms({ id: 'v3', revision: 3, changeKind: 'CORRECTION', correctsVersionId: 'v2', effectiveFrom: '2026-04-01', dailyMinutes: 300 });
        expect(versionInForce([v1, v2], '2026-01-04')).toBeNull();
        expect(versionInForce([v2, v1], '2026-03-01')?.id).toBe('v2');
        // The correction moved the amendment to April: March falls back to v1.
        expect(versionInForce([v1, v2, v3], '2026-03-15')?.id).toBe('v1');
        expect(versionInForce([v1, v2, v3], '2026-04-15')?.id).toBe('v3');
        expect(liveVersions([v3, v2, v1]).map((v) => v.id)).toEqual(['v1', 'v3']);
    });

    it('lets the later of two versions from one day decide', () => {
        const a = terms({ id: 'a', revision: 2, changeKind: 'AMENDMENT', dailyMinutes: 100 });
        expect(versionInForce([a, terms()], '2026-01-05')?.id).toBe('a');
    });

    it("counts a contract's days, less public holidays", () => {
        expect(isoWeekDay('2026-07-12')).toBe(7);
        expect(isPublicHoliday('2026-03-03')).toBe(true);
        expect(isScheduledDay(terms(), '2026-03-03')).toBe(false);
        expect(isScheduledDay(terms({ workDays: [6, 7] }), '2026-07-11')).toBe(true);
        expect(scheduledDaysIn([terms()], '2026-03-02', '2026-03-08')).toBe(4);
        expect(scheduledDaysIn([terms()], '2025-12-01', '2026-01-05')).toBe(1);
    });
});

describe('submission steps', () => {
    it('never leads into direct submission, and settles once', () => {
        const all: SubmissionStatus[] = ['DRAFT', 'VALIDATED', 'APPROVED', 'READY', 'DISPATCHING', 'RECEIVED', 'AWAITING_EVIDENCE', 'UNKNOWN', 'ACCEPTED', 'REJECTED', 'CANCELLED'];
        for (const from of all) {
            expect(submissionStepAllowed(from, 'DISPATCHING')).toBe(false);
            if (['ACCEPTED', 'REJECTED', 'CANCELLED'].includes(from)) {
                expect(all.some((to) => submissionStepAllowed(from, to))).toBe(false);
            }
        }
        expect(submissionStepAllowed('READY', 'ACCEPTED')).toBe(false);
        expect(submissionStepAllowed('RECEIVED', 'ACCEPTED')).toBe(true);
        expect(submissionStepAllowed('RECEIVED', 'CANCELLED')).toBe(false);
        expect(submissionIsOpen('UNKNOWN')).toBe(true);
        expect(submissionIsOpen('AWAITING_EVIDENCE')).toBe(true);
        expect(submissionIsOpen('REJECTED')).toBe(false);
    });

    it('tells an answer to a refusal from a correction of an accepted record', () => {
        const a = (id: string, attempt: number, status: SubmissionStatus) => ({ id, attempt, status });
        expect(nextSubmission('OPEN', [])).toEqual({ kind: 'INITIAL', answers: null });
        expect(nextSubmission('OPEN', [a('s1', 1, 'CANCELLED')])).toEqual({ kind: 'INITIAL', answers: null });
        expect(nextSubmission('OPEN', [a('s1', 1, 'UNKNOWN')])).toEqual({ kind: 'NONE', why: 'RECORD_UNDER_WAY' });
        expect(nextSubmission('OPEN', [a('s1', 1, 'REJECTED')])).toEqual({ kind: 'REMEDIATION', answers: 's1' });
        expect(nextSubmission('REGISTERED', [a('s1', 1, 'REJECTED'), a('s2', 2, 'ACCEPTED')])).toEqual({ kind: 'CORRECTION', answers: 's2' });
        expect(nextSubmission('REGISTERED', [a('s2', 2, 'ACCEPTED'), a('s3', 3, 'REJECTED')])).toEqual({ kind: 'REMEDIATION', answers: 's3' });
        expect(nextSubmission('CANCELLED', [])).toEqual({ kind: 'NONE', why: 'EVENT_CANCELLED' });
    });

    it('keeps a start blocked until the protocol is held and its copy is with the employee', () => {
        const hire = (status: SubmissionStatus, employeeCopyOn: string | null = null) => ({ attempts: [{ attempt: 1, status, employeeCopyOn }] });
        expect(startBlocker(null)).toBe('HIRE_NOT_RECORDED');
        expect(startBlocker({ attempts: [] })).toBe('NOT_SUBMITTED');
        expect(startBlocker(hire('READY'))).toBe('NOT_SUBMITTED');
        expect(startBlocker(hire('CANCELLED'))).toBe('NOT_SUBMITTED');
        expect(startBlocker(hire('RECEIVED'))).toBe('NO_PROTOCOL');
        expect(startBlocker(hire('AWAITING_EVIDENCE'))).toBe('NO_PROTOCOL');
        expect(startBlocker(hire('UNKNOWN'))).toBe('NO_PROTOCOL');
        expect(startBlocker(hire('REJECTED'))).toBe('REFUSED');
        expect(startBlocker(hire('ACCEPTED'))).toBe('NO_EMPLOYEE_COPY');
        expect(startBlocker(hire('ACCEPTED', '2026-07-08'))).toBeNull();
    });
});

describe('the prepared record', () => {
    const record = (over: Partial<RegisterRecord> = {}): RegisterRecord => ({
        format: REGISTER_RECORD_FORMAT,
        rules: 'BG_EETZ_2025/1',
        recordKind: 'INITIAL',
        eventKind: 'HIRE',
        employer: { taxpayerId: '123456789', legalName: 'Employer EOOD' },
        person: { statutoryName: 'Synthetic Person', identifierKind: 'NAP_SERVICE_NUMBER', personalIdentifier: '1234567890' },
        employmentNumber: 'E-0001',
        occurredOn: '2026-07-06',
        effectiveOn: '2026-07-08',
        contract: {
            revision: 1,
            signedOn: '2026-07-06',
            effectiveFrom: '2026-07-08',
            positionTitle: 'Bookkeeper',
            occupationCode: '33131001',
            contractBasis: 'INDEFINITE',
            termEndsOn: null,
            workDays: [1, 2, 3, 4, 5],
            dailyMinutes: 480,
            annualLeaveDays: 20,
            baseSalary: '1500.00',
            salaryCurrency: 'EUR',
        },
        terminationGround: null,
        answersProtocol: null,
        ...over,
    });

    it('passes a complete hire and names every gap by code', () => {
        expect(registerRecordProblems(record())).toEqual([]);
        const bad = record({
            employer: { taxpayerId: '12', legalName: ' ' },
            person: { statutoryName: '', identifierKind: 'EGN', personalIdentifier: '1' },
            occurredOn: '2025-05-31',
            contract: { ...record().contract!, occupationCode: '1', baseSalary: '0', contractBasis: 'FIXED_TERM' },
        });
        expect(registerRecordProblems(bad)).toEqual([
            'EMPLOYER_IDENTIFIER_INVALID',
            'EMPLOYER_NAME_MISSING',
            'PERSON_NAME_MISSING',
            'PERSONAL_IDENTIFIER_INVALID',
            'BEFORE_THE_REGISTER',
            'OCCUPATION_CODE_INVALID',
            'SALARY_INVALID',
            'TERM_INVALID',
        ]);
    });

    it('needs the earlier protocol for anything but a first hire record', () => {
        expect(registerRecordProblems(record({ eventKind: 'AMENDMENT' }))).toEqual(['PRIOR_PROTOCOL_MISSING']);
        expect(registerRecordProblems(record({ recordKind: 'CORRECTION' }))).toEqual(['PRIOR_PROTOCOL_MISSING']);
        expect(registerRecordProblems(record({ eventKind: 'TERMINATION', contract: null, answersProtocol: 'P-1' }))).toEqual(['TERMINATION_GROUND_MISSING']);
        expect(registerRecordProblems(record({ contract: null }))).toEqual(['CONTRACT_MISSING']);
    });

    it('takes a salary as plain decimal text only', () => {
        for (const ok of ['1500', '1500.5', '0.01']) expect(isSalaryText(ok)).toBe(true);
        for (const no of ['0', '0.00', '-1', '1,500', '1500.555', '1e3', '']) expect(isSalaryText(no)).toBe(false);
    });
});

describe('the corrections of one contract version', () => {
    const v = (id: string, correctsVersionId: string | null = null) => ({ id, correctsVersionId });
    const versions = [v('hire'), v('raise'), v('hire-2', 'hire'), v('hire-3', 'hire-2')];

    it('follow it to the one that holds last, past an amendment in between', () => {
        expect(correctionsOf(versions, 'hire').map((x) => x.id)).toEqual(['hire', 'hire-2', 'hire-3']);
        expect(correctionsOf(versions, 'raise').map((x) => x.id)).toEqual(['raise']);
    });

    it('are none for a version the employment does not have', () => {
        expect(correctionsOf(versions, 'elsewhere')).toEqual([]);
    });
});
