/** @jest-environment jsdom */
/**
 * The screens of the Labour Code's limits (Inflect Business P32.3), rendered:
 * a month's overtime against every limit, the answer it waits for, why a shift
 * was worked, the year's limit and book, and each year's leave with the day it
 * lapses.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-hr-time-doubles').navigationDouble);
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
jest.mock('@/lib/hooks/use-tenant-swr', () => jest.requireActual('../helpers/erp-hr-time-doubles').swrDouble);
jest.mock('@/components/ui/combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').comboboxDouble);
jest.mock('@/components/ui/date-picker/date-picker', () => jest.requireActual('../helpers/erp-hr-time-doubles').datePickerDouble);
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { AttendanceClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/attendance/AttendanceClient';
import { LeavePanel } from '@/app/t/[tenantSlug]/(app)/erp/hr/attendance/LeavePanel';
import { BalanceFigures } from '@/app/t/[tenantSlug]/(app)/erp/hr/_time/BalanceFigures';
import { LEAVE_NOTICE_CODES } from '@/lib/erp/hr/leave-years';
import { OVERTIME_FINDING_CODES, type OvertimeFinding } from '@/lib/erp/hr/labour-limits';
import type { LeaveStatements, OvertimeAgreementsView, OvertimeBookView, OvertimeMonthView, OvertimePersonView, OvertimeShiftView } from '@/lib/erp/hr/labour-wire';
import type { HrAccess, LeaveBalanceView } from '@/lib/erp/hr/wire';
import { api, hrAccess, resetApi, settle } from '../helpers/erp-hr-time-doubles';

const MONTH = '/erp/hr/months/2027-02/overtime';
const AGREEMENTS = '/erp/hr/payroll/overtime-agreements?bookId=b-1';
const BOOK = '/erp/hr/payroll/overtime-book?bookId=b-1&year=2027';
const LEAVE = '/erp/hr/employments/e-1/leave';
const byId = (id: string) => document.getElementById(id);
const click = (id: string) => fireEvent.click(byId(id)!);
const type = (id: string, value: string) => fireEvent.change(byId(id) ?? screen.getByTestId(id), { target: { value } });

const TWO_DAYS: OvertimeFinding = { code: 'TWO_DAYS', from: '2027-02-08', to: '2027-02-09', day: '2027-02-09', minutes: 240, limitMinutes: 180 };
const NO_CASE: OvertimeFinding = { code: 'CASE_NOT_RECORDED', from: '2027-02-09', to: '2027-02-09', day: '2027-02-09', minutes: 120, limitMinutes: null };

const shift = (over: Partial<OvertimeShiftView> = {}): OvertimeShiftView => ({
    shiftId: 's-1', workedOn: '2027-02-09', shiftStatus: 'APPROVED', startsAt: '2027-02-09T16:00:00.000Z', endsAt: '2027-02-09T18:00:00.000Z', timeZone: 'Europe/Sofia',
    workingDayMinutes: 120, restDayMinutes: 0, holidayMinutes: 0, nightMinutes: 0, caseNo: 0, stated: null, ...over,
});
const person = (over: Partial<OvertimePersonView> = {}): OvertimePersonView => ({
    employmentId: 'e-1', employmentNumber: 'E-0001', employeeName: 'Mila Georgieva',
    use: { yearMinutes: 600, yearLimitMinutes: 9_000, monthMinutes: 240, monthNightMinutes: 0, weekMinutes: 240, weekNightMinutes: 0, twoDaysMinutes: 240, twoDaysNightMinutes: 0, outsideLimitsMinutes: 0 },
    findings: [NO_CASE, TWO_DAYS], findingsHash: 'a'.repeat(64), acknowledgement: null, shifts: [shift()], can: { recordCase: true, acknowledge: true, needsCase: false }, ...over,
});
const month = (over: Partial<OvertimeMonthView> = {}): OvertimeMonthView => ({ bookId: 'b-1', periodCode: '2027-02', enforced: true, yearHours: 150, people: [person()], ...over });
const open = (access: Partial<HrAccess> = {}, at = '2027-02') => render(<AttendanceClient access={hrAccess(access)} today="2027-02-20" initialLocation={{ view: 'overtime', month: at }} />);

beforeEach(() => {
    mockLocale = 'en';
    resetApi('/t/acme/erp/hr/attendance?view=overtime');
});

describe('a month of overtime', () => {
    it('shows what each person used of every limit and who still has to answer', () => {
        api.stored.set(MONTH, month({ people: [person(), person({ employmentId: 'e-2', employeeName: 'Petar Kolev', findings: [] })] }));
        open();
        const rows = within(screen.getByTestId('hr-overtime-table')).getAllByRole('row');
        expect(rows[1].textContent).toMatch(/Mila Georgieva.*Waits for an answer.*4 h of 30 h.*0 h of 20 h.*4 h of 6 h.*4 h of 3 h.*10 h of 150 h/);
        expect(rows[2].textContent).toContain('Within the limits');
        expect(byId('hr-overtime-kept')!.textContent).toContain('always stays on record and is paid');
        // No payroll key: neither the year nor its employers are asked for.
        expect(screen.queryByTestId('hr-overtime-year')).toBeNull();
        expect(api.read.filter((p) => p.includes('/payroll/'))).toEqual([]);
    });

    it('asks nobody for an answer before 2027', () => {
        api.stored.set('/erp/hr/months/2026-12/overtime', month({ periodCode: '2026-12', enforced: false, people: [person({ can: { recordCase: true, acknowledge: false, needsCase: false } })] }));
        open({}, '2026-12');
        expect(byId('hr-overtime-kept')!.textContent).toContain('no month waits');
        fireEvent.click(screen.getByText('Mila Georgieva'));
        expect(screen.getByTestId('hr-overtime-sheet').textContent).toContain('What to answer for');
        expect(byId('hr-overtime-answer')).toBeNull();
        expect(byId('hr-overtime-waiting')).toBeNull();
    });

    it('records the answer for the findings on screen, and shows changed ones before it takes another', async () => {
        api.stored.set(MONTH, month());
        open();
        fireEvent.click(screen.getByText('Mila Georgieva'));
        click('hr-overtime-answer');
        click('hr-overtime-answer-form-submit');
        expect(byId('hr-overtime-answer-form-error')!.textContent).toBe('Write the reason.');
        type('hr-overtime-answer-reason', ' The pump broke. ');
        api.stored.set(MONTH, month({ people: [person({ findings: [TWO_DAYS], findingsHash: 'b'.repeat(64) })] }));
        api.answers.push({ status: 409, reason: 'ERP_STALE_VERSION' });
        click('hr-overtime-answer-form-submit');
        await settle();
        expect(byId('hr-overtime-answer-form-stale')).toBeTruthy();
        expect(byId('hr-overtime-answer-form')!.textContent).not.toContain('nobody recorded why');
        api.answers.push({ status: 200 });
        click('hr-overtime-answer-form-submit');
        await settle();
        expect(api.sent.map((s) => [s.url, s.body])).toEqual([
            ['/api/t/acme/erp/hr/months/2027-02/overtime/e-1', { findingsHash: 'a'.repeat(64), reason: 'The pump broke.', expectedNo: 0 }],
            ['/api/t/acme/erp/hr/months/2027-02/overtime/e-1', { findingsHash: 'b'.repeat(64), reason: 'The pump broke.', expectedNo: 0 }],
        ]);
        expect(byId('hr-overtime-answer-form')).toBeNull();
    });

    it('shows a given answer, and asks again once something changed', () => {
        const given = { recordNo: 1, current: true, reason: 'The pump broke.', byName: 'Ana Petrova', at: '2027-03-01T09:00:00.000Z' };
        api.stored.set(MONTH, month({ people: [person({ acknowledgement: given })] }));
        const { unmount } = open();
        fireEvent.click(screen.getByText('Mila Georgieva'));
        expect(byId('hr-overtime-answered')!.textContent).toMatch(/^Ana Petrova, .*: The pump broke\.$/);
        expect(byId('hr-overtime-answer')).toBeNull();
        unmount();
        api.stored.set(MONTH, month({ people: [person({ acknowledgement: { ...given, current: false } })] }));
        open();
        fireEvent.click(screen.getByText('Mila Georgieva'));
        expect(byId('hr-overtime-waiting')!.textContent).toContain('has to be given again');
        expect(byId('hr-overtime-answer')).toBeTruthy();
    });

    it('sends whoever may not answer to the shift\'s case first', () => {
        api.stored.set(MONTH, month({ people: [person({ can: { recordCase: true, acknowledge: false, needsCase: true } })] }));
        open();
        fireEvent.click(screen.getByText('Mila Georgieva'));
        expect(byId('hr-overtime-answer')).toBeNull();
        expect(byId('hr-overtime-waiting')!.textContent).toContain('Record it first');
    });

    it('records why a shift was worked, with its order, the consent and the day of rest', async () => {
        api.stored.set(MONTH, month({ people: [person({ shifts: [shift({ workedOn: '2027-02-13', workingDayMinutes: 0, restDayMinutes: 120 })] })] }));
        open();
        fireEvent.click(screen.getByText('Mila Georgieva'));
        fireEvent.click(screen.getByRole('button', { name: /^Record reason for/ }));
        const problem = () => byId('hr-overtime-case-error')!.textContent;
        click('hr-overtime-case-submit');
        expect(problem()).toBe('Choose why overtime was worked.');
        click('hr-overtime-case-6');
        click('hr-overtime-case-submit');
        expect(problem()).toBe('Enter the number and the day of the order.');
        type('hr-overtime-order', '12');
        type('hr-overtime-ordered-on', '2027-02-11');
        click('hr-overtime-case-submit');
        expect(problem()).toBe('Say who worked it.');
        click('hr-overtime-person-AGREED_IN_WRITING');
        click('hr-overtime-case-submit');
        expect(problem()).toBe('Enter the day of the written consent.');
        type('hr-overtime-agreed-on', '2027-02-12');
        type('hr-overtime-rest-on', '2027-02-17');
        api.answers.push({ status: 201 });
        click('hr-overtime-case-submit');
        await settle();
        expect(api.sent).toEqual([{
            url: '/api/t/acme/erp/hr/shifts/s-1/overtime-case', method: 'POST',
            body: { overtimeCase: 6, orderNumber: '12', orderedOn: '2027-02-11', person: 'AGREED_IN_WRITING', agreedOn: '2027-02-12', restDayOn: '2027-02-17', expectedNo: 0 },
        }]);
    });

    it('asks for no day of rest after a working day, and sends no consent once somebody is not protected', async () => {
        const stated = { overtimeCase: 6, orderNumber: '12', orderedOn: '2027-02-08', person: 'AGREED_IN_WRITING', agreedOn: '2027-02-08', restDayOn: null } as const;
        api.stored.set(MONTH, month({ people: [person({ shifts: [shift({ caseNo: 2, stated })] })] }));
        open();
        fireEvent.click(screen.getByText('Mila Georgieva'));
        expect(screen.getByTestId('hr-overtime-shift').textContent).toMatch(/2 h on a working day.*Finishing work that was begun.*Order 12 of .*Agreed in writing on/);
        fireEvent.click(screen.getByRole('button', { name: /^Change reason for/ }));
        expect(screen.queryByTestId('hr-overtime-rest-on')).toBeNull();
        click('hr-overtime-person-NOT_PROTECTED');
        api.answers.push({ status: 201 });
        click('hr-overtime-case-submit');
        await settle();
        expect(api.sent[0].body).toMatchObject({ person: 'NOT_PROTECTED', agreedOn: null, expectedNo: 2 });
    });

    it('offers no act the server does not allow', () => {
        api.stored.set(MONTH, month({ people: [person({ can: { recordCase: false, acknowledge: false, needsCase: false } })] }));
        open();
        fireEvent.click(screen.getByText('Mila Georgieva'));
        expect(byId('hr-overtime-answer')).toBeNull();
        expect(screen.queryByRole('button', { name: /reason for/ })).toBeNull();
    });

    it.each(['en', 'bg'] as const)('has words for every finding in %s', (lang) => {
        mockLocale = lang;
        api.stored.set(MONTH, month({ people: [person({ findings: OVERTIME_FINDING_CODES.map((code) => ({ ...TWO_DAYS, code })) })] }));
        open();
        fireEvent.click(screen.getByText('Mila Georgieva'));
        const items = [...screen.getByTestId('hr-overtime-findings').children].map((li) => li.textContent!);
        expect(new Set(items).size).toBe(OVERTIME_FINDING_CODES.length);
        expect(items.filter((text) => /[{}]|labourLimits|undefined/.test(text))).toEqual([]);
        if (lang === 'bg') expect(items.filter((text) => !/[а-я]{4}/.test(text))).toEqual([]);
    });
});

describe('the year, for whoever reads payroll', () => {
    const agreements = (over: Partial<OvertimeAgreementsView> = {}): OvertimeAgreementsView => ({ bookId: 'b-1', latestNumber: 0, agreements: [], can: { propose: true }, ...over });
    const view: OvertimeBookView = {
        bookId: 'b-1', employerName: 'Demo', year: 2027,
        rows: [{
            shiftId: 's-1', employmentNumber: 'E-0001', statutoryName: 'Мила Георгиева', orderNumber: null, orderedOn: null, overtimeCase: null, startsAt: '2027-02-09T16:00:00.000Z',
            endsAt: '2027-02-09T18:00:00.000Z', timeZone: 'Europe/Sofia', minutes: 120, nightMinutes: 0, dayKind: 'WORKING_DAY', amountMinor: null, restDayOn: null,
        }],
        report: {
            year: 2027, dueOn: '2028-01-31', people: 1, minutes: 120, workingDayMinutes: 120, restDayMinutes: 0, holidayMinutes: 0, nightMinutes: 0, byCase: [], overYearLimit: 1,
            yearHours: 150, agreementReference: null, openMonths: ['2027-03'], withoutOrder: 1, withoutAmount: 2,
        },
    };
    const openYear = (of = agreements()) => {
        api.stored.set(MONTH, month());
        api.stored.set('/erp/hr/payroll/books', { items: [{ id: 'b-1', code: 'BG', name: 'Demo' }] });
        api.stored.set(AGREEMENTS, of);
        api.stored.set(BOOK, view);
        open({ payroll: true });
    };

    it('reads the book only when somebody asks for it, and says what it lacks', () => {
        openYear();
        expect(screen.getByTestId('hr-overtime-year').textContent).toMatch(/at most 150 hours.*labour inspectorate by .*2028.*Nothing is sent/);
        expect(api.read).not.toContain(BOOK);
        click('hr-overtime-book-open');
        expect(api.read).toContain(BOOK);
        const gaps = byId('hr-overtime-book-gaps')!.textContent!;
        expect(gaps).toMatch(/March 2027.*1 shift has no order recorded.*2 shifts have no known payment.*1 person passed the limit of 150 hours/);
        expect(screen.getByTestId('hr-overtime-book-table').textContent).toMatch(/Мила Георгиева.*2 h.*Not recorded.*Not known yet/);
    });

    it('proposes a yearly limit within the law, and another person decides it', async () => {
        openYear();
        click('hr-overtime-agreement-open');
        type('hr-overtime-agreement-yearHours', '301');
        click('hr-overtime-agreement-submit');
        expect(byId('hr-overtime-agreement-error')!.textContent).toContain('from 150 to 300');
        type('hr-overtime-agreement-yearHours', '300');
        type('hr-overtime-agreement-sourceReference', 'КТД № 4, чл. 12');
        api.answers.push({ status: 201 });
        click('hr-overtime-agreement-submit');
        await settle();
        expect(api.sent[0]).toMatchObject({ url: '/api/t/acme/erp/hr/payroll/overtime-agreements', body: { bookId: 'b-1', fromYear: 2027, yearHours: 300, sourceReference: 'КТД № 4, чл. 12', expectedNumber: 0 } });
        cleanup();
        api.sent.length = 0;
        openYear(agreements({
            latestNumber: 1,
            agreements: [{ id: 'g-1', agreementNumber: 1, fromYear: 2027, yearHours: 300, sourceReference: 'КТД № 4', status: 'DRAFT', preparedByName: null, preparedAt: '2027-02-01T09:00:00.000Z', decidedByName: null, decidedAt: null, version: 1, can: { decide: true } }],
        }));
        click('hr-overtime-agreement-1-approve');
        api.answers.push({ status: 200 });
        click('hr-overtime-agreement-decide-submit');
        await settle();
        expect(api.sent).toEqual([{ url: '/api/t/acme/erp/hr/payroll/overtime-agreements/g-1/decision', method: 'POST', body: { expectedVersion: 1, decision: 'APPROVED' } }]);
        expect(api.reread).toContain(MONTH);
    });

    it('says so when a file could not be downloaded', async () => {
        openYear();
        api.answers.push('lost');
        click('hr-overtime-download-BOOK_PDF');
        await settle();
        expect(api.sent[0].url).toBe('/api/t/acme/erp/hr/payroll/overtime-book/export?bookId=b-1&year=2027&form=BOOK_PDF');
        expect(screen.getByRole('alert').textContent).toContain('could not be downloaded');
    });
});

describe('leave by its years', () => {
    const year = (over: Partial<LeaveBalanceView['years'][number]>) => ({ year: 2026, given: 20, taken: 17, takenInYear: 17, postponed: 0, lapsed: 0, left: 3, lapsesAfter: '2028-12-31', ...over });
    const balance = (over: Partial<LeaveBalanceView> = {}): LeaveBalanceView => ({
        employmentId: 'e-1', through: '2027-12-31', opening: 3, earned: 20, taken: 0, requested: 0, lapsed: 0, available: 23, openingRecorded: true,
        years: [year({}), year({ year: 2027, taken: 0, left: 20, lapsesAfter: '2029-12-31' })], notices: [], ...over,
    });
    const statements = (over: Partial<LeaveStatements> = {}): LeaveStatements => ({
        service: { recordNo: 0, months: null, evidence: null }, openingYears: { recordNo: 0, years: null, evidence: null }, postponed: [], canRecord: true, ...over,
    });

    it('tells a person which days lapse when, and nothing of what is used up', () => {
        render(<BalanceFigures balance={balance({ lapsed: 2, years: [year({ year: 2024, left: 0 }), year({}), year({ year: 2025, left: 1, lapsesAfter: null })] })} />);
        const lines = [...screen.getByTestId('hr-leave-years').children].map((li) => li.textContent);
        expect(lines).toHaveLength(2);
        expect(lines[0]).toMatch(/^2026: 3 days left, to be used by .*2028\.$/);
        expect(lines[1]).toBe('2025: 1 day left. It was postponed and does not lapse yet.');
        expect(screen.getByTestId('hr-leave-balance').textContent).toContain('Lapsed2');
    });

    it.each(['en', 'bg'] as const)('has words for every notice in %s', (lang) => {
        mockLocale = lang;
        render(<BalanceFigures balance={balance({ notices: LEAVE_NOTICE_CODES.map((code) => ({ code, year: 2026, days: 3, day: '2027-06-30' })) })} />);
        const items = [...byId('hr-leave-notices')!.querySelectorAll('li')].map((li) => li.textContent!);
        expect(new Set(items).size).toBe(LEAVE_NOTICE_CODES.length);
        expect(items.filter((text) => /[{}]|labourLimits|undefined/.test(text))).toEqual([]);
    });

    it('records the service before, the years brought forward and a postponement', async () => {
        api.stored.set(LEAVE, balance());
        api.stored.set(`${LEAVE}/statements`, statements({ postponed: [{ year: 2025, recordNo: 1, days: 4, reasonEndedIn: null, postponedFor: 'OTHER_LEAVE' }] }));
        render(<LeavePanel employmentId="e-1" mayRecordOpening />);
        expect(screen.getByTestId('hr-leave-statements').textContent).toContain('2025: 4 days postponed. Because of another leave. The reason still stands.');

        click('hr-leave-state-SERVICE_BEFORE');
        click('hr-leave-statement-submit');
        expect(byId('hr-leave-statement-error')!.textContent).toContain('0 for a first job');
        type('hr-leave-service-months', '0');
        type('hr-leave-evidence', 'Stated at hiring');
        api.answers.push({ status: 201 });
        click('hr-leave-statement-submit');
        await settle();

        click('hr-leave-state-OPENING_YEARS');
        type('hr-leave-opening-year-0', '2025');
        type('hr-leave-opening-days-0', '1');
        click('hr-leave-opening-more');
        type('hr-leave-opening-year-1', '2026');
        type('hr-leave-opening-days-1', '2');
        type('hr-leave-evidence', 'The former program');
        api.answers.push({ status: 201 });
        click('hr-leave-statement-submit');
        await settle();

        click('hr-leave-state-LEAVE_POSTPONED-2025');
        type('hr-leave-postponed-ended', '2027');
        api.answers.push({ status: 201 });
        click('hr-leave-statement-submit');
        await settle();

        expect(api.sent.map((s) => s.body)).toEqual([
            { statement: 'SERVICE_BEFORE', months: 0, evidence: 'Stated at hiring', expectedNo: 0 },
            { statement: 'OPENING_YEARS', years: [{ year: 2025, days: 1 }, { year: 2026, days: 2 }], evidence: 'The former program', expectedNo: 0 },
            { statement: 'LEAVE_POSTPONED', year: 2025, days: 4, reasonEndedIn: 2027, postponedFor: 'OTHER_LEAVE', expectedNo: 1 },
        ]);
        expect(api.reread.filter((p) => p === LEAVE)).toHaveLength(3);
    });

    it('offers nothing to record on one’s own leave', () => {
        api.stored.set(LEAVE, balance());
        api.stored.set(`${LEAVE}/statements`, statements({ canRecord: false }));
        render(<LeavePanel employmentId="e-1" mayRecordOpening={false} />);
        expect(within(screen.getByTestId('hr-leave-statements')).queryAllByRole('button')).toEqual([]);
    });
});
