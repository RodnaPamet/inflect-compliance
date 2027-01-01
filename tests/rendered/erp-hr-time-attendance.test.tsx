/**
 * ERP's attendance page (Inflect Business P22.3), rendered: a month's shifts,
 * its absences, and the month for payroll.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-hr-time-doubles').intlDouble);
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-hr-time-doubles').navigationDouble);
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
jest.mock('@/lib/hooks/use-tenant-swr', () => jest.requireActual('../helpers/erp-hr-time-doubles').swrDouble);
jest.mock('@/components/ui/async-combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').asyncComboboxDouble);
jest.mock('@/components/ui/combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').comboboxDouble);
jest.mock('@/components/ui/date-picker/date-picker', () => jest.requireActual('../helpers/erp-hr-time-doubles').datePickerDouble);
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { AttendanceClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/attendance/AttendanceClient';
import type { AttendanceView } from '@/app/t/[tenantSlug]/(app)/erp/hr/_time/time-ui';
import type { AbsenceView, HrAccess, MonthLineView, MonthView, ShiftView } from '@/lib/erp/hr/wire';
import { api, hrAccess, resetApi, settle } from '../helpers/erp-hr-time-doubles';

const RANGE = 'from=2027-02-01&to=2027-02-28';
const SHIFTS = `/erp/hr/shifts?${RANGE}`;
const ABSENCES = `/erp/hr/absences?${RANGE}`;
const MONTH = '/erp/hr/months/2027-02';
const PERSON = { employmentId: 'e-1', employmentNumber: 'E-0001', employeeName: 'Mila Georgieva' };

function shift(over: Partial<ShiftView> = {}): ShiftView {
    return {
        id: 's-1',
        ...PERSON,
        shiftKind: 'WORKED',
        shiftStatus: 'RECORDED',
        workedOn: '2027-02-08',
        startsAt: '2027-02-08T07:00:00.000Z',
        endsAt: '2027-02-08T16:00:00.000Z',
        timeZone: 'Europe/Sofia',
        breakMinutes: 60,
        overtimeMinutes: 0,
        version: 3,
        can: { approve: true, void: true, confirm: false },
        ...over,
    };
}

function absence(over: Partial<AbsenceView> = {}): AbsenceView {
    return {
        id: 'a-1',
        ...PERSON,
        absenceKind: 'RESTRICTED',
        absenceStatus: 'APPROVED',
        startsOn: '2027-02-10',
        endsOn: '2027-02-12',
        workingDays: 3,
        version: 4,
        can: { decide: false, cancel: false, readMedical: false, changeRecord: true },
        ...over,
    };
}

function line(over: Partial<MonthLineView> = {}): MonthLineView {
    return { ...PERSON, payCode: 'REGULAR', minutes: 9600, days: 20, adjustedMinutes: 0, adjustedDays: 0, ...over };
}

function month(over: Partial<MonthView> = {}): MonthView {
    return {
        bookId: 'book-1',
        periodCode: '2027-02',
        state: 'OPEN',
        revision: 0,
        version: null,
        contentHash: 'hash-1',
        approvedAt: null,
        approvedByName: null,
        reopenCause: null,
        reopenedAt: null,
        blockers: [],
        warnings: [],
        lines: [line()],
        can: { approve: true, reopen: false },
        ...over,
    };
}

function open(view: AttendanceView, access: Partial<HrAccess> = {}) {
    return render(<AttendanceClient access={hrAccess(access)} today="2027-02-20" initialLocation={{ view, month: '2027-02' }} />);
}
const byId = (id: string) => document.getElementById(id);
const click = (id: string) => fireEvent.click(byId(id)!);
/** Answers the question on screen with its own button. */
const confirm = (label: string) => {
    const dialogs = screen.getAllByRole('dialog');
    fireEvent.click(within(dialogs[dialogs.length - 1]).getByRole('button', { name: label }));
};

const originalFetch = global.fetch;
beforeEach(() => resetApi('/t/acme/erp/hr/attendance'));
afterAll(() => {
    global.fetch = originalFetch;
});

describe('shifts', () => {
    it('reads the month on screen and shows local times, hours less the break, and overtime', () => {
        api.stored.set(SHIFTS, { items: [shift({ overtimeMinutes: 90 })], nextCursor: null });
        open('shifts');
        const table = screen.getByTestId('hr-shifts-table');
        expect(table.textContent).toContain('09:00–18:00');
        expect(within(table).getByText('8 h')).toBeTruthy();
        expect(within(table).getByText('1 h 30 min')).toBeTruthy();
    });

    it('moves to another month in the URL and reads that month', () => {
        api.stored.set(SHIFTS, { items: [shift()], nextCursor: null });
        open('shifts');
        click('hr-time-month-next');
        expect(window.location.search).toBe('?month=2027-03');
        expect(api.read).toContain('/erp/hr/shifts?from=2027-03-01&to=2027-03-31');
        expect(screen.queryByText('Mila Georgieva')).toBeNull();
    });

    it('offers only the acts the server allows', () => {
        api.stored.set(SHIFTS, { items: [shift({ can: { approve: false, void: false, confirm: false } })], nextCursor: null });
        open('shifts', { manage: false, approve: false });
        expect(byId('hr-shifts-record')).toBeNull();
        expect(byId('hr-shifts-plan')).toBeNull();
        fireEvent.click(screen.getByText('Mila Georgieva'));
        expect(screen.getByTestId('hr-shift-sheet')).toBeTruthy();
        expect(byId('hr-shift-approve')).toBeNull();
        expect(byId('hr-shift-void')).toBeNull();
    });

    it('approves the chosen shifts the server allows, and no others', async () => {
        const other = shift({ id: 's-2', employeeName: 'Petar Kolev', can: { approve: false, void: false, confirm: false } });
        api.stored.set(SHIFTS, { items: [shift(), other], nextCursor: null });
        open('shifts');
        fireEvent.click(screen.getByText('Mila Georgieva'));
        fireEvent.click(screen.getByText('Petar Kolev'));
        api.answers.push({ status: 200 });
        fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);
        await settle();
        expect(api.sent).toEqual([{ url: '/api/t/acme/erp/hr/shifts/approvals', method: 'POST', body: { shiftIds: ['s-1'] } }]);
        expect(api.reread).toContain(SHIFTS);
    });

    const plan = (over: Partial<ShiftView> = {}) =>
        shift({ id: 'p-1', shiftKind: 'PLANNED', can: { approve: false, void: true, confirm: true }, ...over });

    it('confirms the chosen planned shifts as worked, and says how many could not be', async () => {
        const future = plan({ id: 'p-2', employeeName: 'Petar Kolev', can: { approve: false, void: true, confirm: false } });
        api.stored.set(SHIFTS, { items: [plan(), future], nextCursor: null });
        open('shifts');
        fireEvent.click(screen.getByText('Mila Georgieva'));
        fireEvent.click(screen.getByText('Petar Kolev'));
        api.answers.push({ status: 200, body: { items: [{ shiftId: 'p-1', outcome: 'REFUSED', code: 'ERP_HR_SHIFT_DURING_ABSENCE' }] } });
        fireEvent.click(screen.getAllByRole('button', { name: 'Confirm as worked' })[0]);
        await settle();
        expect(api.sent).toEqual([{ url: '/api/t/acme/erp/hr/shifts/confirmations', method: 'POST', body: { shiftIds: ['p-1'] } }]);
        expect(byId('hr-shifts-notice')!.textContent).toContain('1');
        expect(api.reread).toContain(SHIFTS);
    });

    it('confirms a plan from its sheet, or with the times really worked in place of it', async () => {
        api.stored.set(SHIFTS, { items: [plan()], nextCursor: null });
        open('shifts');
        fireEvent.doubleClick(screen.getByText('Mila Georgieva'));
        api.answers.push({ status: 200, body: { items: [{ shiftId: 'p-1', outcome: 'CONFIRMED', code: null }] } }, { status: 201 });
        click('hr-shift-confirm');
        await settle();
        expect(api.sent[0].body).toEqual({ shiftIds: ['p-1'] });
        click('hr-shift-correct');
        // The person and the day stay as planned; the times start from the plan's own.
        expect(byId('hr-shift-day')).toBeNull();
        expect((byId('hr-shift-start') as HTMLInputElement).value).toBe('09:00');
        fireEvent.change(byId('hr-shift-end')!, { target: { value: '17:00' } });
        click('hr-shift-submit');
        await settle();
        expect(api.sent[1]).toMatchObject({
            url: '/api/t/acme/erp/hr/shifts',
            body: { employmentId: 'e-1', shiftKind: 'WORKED', workedOn: '2027-02-08', startMinute: 540, endMinute: 1020, breakMinutes: 60, plannedShiftId: 'p-1' },
        });
        expect(byId('hr-shift-submit')).toBeNull();
    });

    it('offers no confirmation of a plan the server does not allow', () => {
        api.stored.set(SHIFTS, { items: [plan({ can: { approve: false, void: true, confirm: false } })], nextCursor: null });
        open('shifts');
        fireEvent.doubleClick(screen.getByText('Mila Georgieva'));
        expect(byId('hr-shift-confirm')).toBeNull();
        expect(byId('hr-shift-correct')).toBeNull();
        expect(byId('hr-shift-void')).toBeTruthy();
    });

    it('voids against the version on screen; when that moved, reads again and voids the new one only when asked', async () => {
        api.stored.set(SHIFTS, { items: [shift()], nextCursor: null });
        open('shifts');
        // Where rows can be chosen for approval, one click chooses and two open.
        fireEvent.doubleClick(screen.getByText('Mila Georgieva'));
        api.answers.push({ status: 409, reason: 'ERP_STALE_VERSION' }, { status: 200 });
        api.stored.set(SHIFTS, { items: [shift({ version: 5 })], nextCursor: null });
        click('hr-shift-void');
        confirm('Void shift');
        await settle();
        expect(api.sent.map((s) => s.body)).toEqual([{ expectedVersion: 3 }]);
        expect(api.reread).toContain(SHIFTS);
        expect(byId('hr-shifts-notice')!.textContent).toContain('Somebody changed this in the meantime');
        click('hr-shift-void');
        confirm('Void shift');
        await settle();
        expect(api.sent[1]).toEqual({ url: '/api/t/acme/erp/hr/shifts/s-1/void', method: 'POST', body: { expectedVersion: 5 } });
    });

    it('sends a shift again under the same command id after a lost answer, and another shift under a new one', async () => {
        api.stored.set(SHIFTS, { items: [], nextCursor: null });
        open('shifts');
        click('hr-shifts-record');
        fireEvent.click(screen.getByTestId('hr-shift-person'));
        fireEvent.change(byId('hr-shift-start')!, { target: { value: '22:00' } });
        fireEvent.change(byId('hr-shift-end')!, { target: { value: '06:00' } });
        api.answers.push('lost', 'lost', { status: 201 });
        click('hr-shift-submit');
        await settle();
        expect(screen.getByRole('alert').textContent).toContain('recorded only once');
        click('hr-shift-submit');
        await settle();
        fireEvent.change(byId('hr-shift-end')!, { target: { value: '07:00' } });
        click('hr-shift-submit');
        await settle();
        const [first, retry, other] = api.sent.map((s) => s.body);
        // An end before the start is the next morning.
        expect(first).toMatchObject({ employmentId: 'e-1', shiftKind: 'WORKED', workedOn: '2027-02-20', startMinute: 1320, endMinute: 1800, breakMinutes: 60 });
        expect(typeof first.commandId).toBe('string');
        expect(retry).toEqual(first);
        expect(other.endMinute).toBe(1860);
        expect(other.commandId).not.toBe(first.commandId);
        expect(byId('hr-shift-submit')).toBeNull();
        expect(api.reread).toContain(SHIFTS);
    });
});

describe('absences', () => {
    const medicalRead = () => api.read.some((path) => path.includes('/medical'));

    it.each([
        ['the reader lacks medical access', { medical: false }, { decide: false, cancel: false, readMedical: true, changeRecord: true }],
        ['the server says this one may not be read', { medical: true }, { decide: false, cancel: false, readMedical: false, changeRecord: true }],
    ])('neither shows nor asks for medical details when %s', (_, access, can) => {
        api.stored.set(ABSENCES, { items: [absence({ can })], nextCursor: null });
        open('absences', access);
        fireEvent.click(screen.getByText('Mila Georgieva'));
        expect(screen.getByTestId('hr-absence-sheet')).toBeTruthy();
        expect(screen.queryByTestId('hr-medical-panel')).toBeNull();
        expect(document.body.textContent).not.toMatch(/medical|sick|certificate/i);
        expect(medicalRead()).toBe(false);
    });

    it('shows medical details to a reader who may see them, and saves them against the version read', async () => {
        const path = '/erp/hr/absences/a-1/medical';
        api.stored.set(ABSENCES, { items: [absence({ absenceKind: 'SICKNESS', can: { decide: false, cancel: false, readMedical: true, changeRecord: true } })], nextCursor: null });
        api.stored.set(path, { absenceId: 'a-1', medicalCertificateRef: 'CERT-TEST-1', medicalNote: null, version: 4 });
        open('absences', { medical: true });
        expect(medicalRead()).toBe(false);
        fireEvent.click(screen.getByText('Mila Georgieva'));
        expect(screen.getByTestId('hr-medical-panel').textContent).toContain('CERT-TEST-1');
        click('hr-medical-edit');
        fireEvent.change(byId('hr-medical-certificate')!, { target: { value: 'CERT-TEST-2' } });
        api.answers.push({ status: 409, reason: 'ERP_STALE_VERSION' }, { status: 200 });
        api.stored.set(path, { absenceId: 'a-1', medicalCertificateRef: 'CERT-TEST-9', medicalNote: null, version: 5 });
        click('hr-medical-save');
        await settle();
        // Read again, with what was typed kept beside it.
        expect(screen.getByTestId('hr-medical-panel').textContent).toContain('CERT-TEST-9');
        expect(screen.getByTestId('hr-medical-panel').textContent).toContain('Somebody changed this in the meantime');
        expect((byId('hr-medical-certificate') as HTMLInputElement).value).toBe('CERT-TEST-2');
        click('hr-medical-save');
        await settle();
        expect(api.sent.map((s) => [s.method, s.body.expectedVersion, s.body.medicalCertificateRef])).toEqual([
            ['PUT', 4, 'CERT-TEST-2'],
            ['PUT', 5, 'CERT-TEST-2'],
        ]);
    });

    it('reads a withheld reason as the same word in the list, the sheet and the month', () => {
        api.stored.set(ABSENCES, { items: [absence()], nextCursor: null });
        const { unmount } = open('absences');
        expect(within(screen.getByTestId('hr-absences-table')).getAllByText('Absence')).toHaveLength(1);
        fireEvent.click(screen.getByText('Mila Georgieva'));
        expect(screen.getByTestId('hr-absence-reason').textContent).toBe('Absence');
        unmount();
        api.stored.set(MONTH, month({ lines: [line({ payCode: 'ABSENCE', minutes: 0, days: 3 })] }));
        open('months');
        expect(within(screen.getByTestId('hr-month-lines-table')).getByText('Absence')).toBeTruthy();
    });

    it('never asks the server to filter or sort by reason', () => {
        api.stored.set(ABSENCES, { items: [absence()], nextCursor: null });
        open('absences', { medical: true });
        expect(api.read.filter((path) => path.startsWith('/erp/hr/absences')).every((path) => path === ABSENCES)).toBe(true);
        const header = within(screen.getByTestId('hr-absences-table')).getAllByText('Reason')[0].closest('th')!;
        expect(within(header).queryByRole('button')).toBeNull();
    });

    it('offers sick leave and its fields only with medical access', () => {
        api.stored.set(ABSENCES, { items: [], nextCursor: null });
        const { unmount } = open('absences');
        click('hr-absences-record');
        const kinds = () => within(screen.getByTestId('hr-absence-kind')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
        expect(kinds()).toEqual(['', 'PAID_LEAVE', 'UNPAID_LEAVE']);
        expect(byId('hr-absence-certificate')).toBeNull();
        unmount();
        open('absences', { medical: true });
        click('hr-absences-record');
        expect(kinds()).toContain('SICKNESS');
        fireEvent.change(screen.getByTestId('hr-absence-kind'), { target: { value: 'SICKNESS' } });
        expect(byId('hr-absence-certificate')).not.toBeNull();
    });

    it('drops the medical fields when the reason is changed back before sending', async () => {
        api.stored.set(ABSENCES, { items: [], nextCursor: null });
        open('absences', { medical: true });
        click('hr-absences-record');
        fireEvent.click(screen.getByTestId('hr-absence-person'));
        fireEvent.change(screen.getByTestId('hr-absence-from'), { target: { value: '2027-02-10' } });
        fireEvent.change(screen.getByTestId('hr-absence-kind'), { target: { value: 'SICKNESS' } });
        fireEvent.change(byId('hr-absence-certificate')!, { target: { value: 'CERT-TEST-1' } });
        fireEvent.change(screen.getByTestId('hr-absence-kind'), { target: { value: 'UNPAID_LEAVE' } });
        api.answers.push('lost', { status: 201 });
        click('hr-absence-submit');
        await settle();
        click('hr-absence-submit');
        await settle();
        const [first, retry] = api.sent.map((s) => s.body);
        expect(first).toEqual({ employmentId: 'e-1', absenceKind: 'UNPAID_LEAVE', startsOn: '2027-02-10', endsOn: '2027-02-10', commandId: expect.any(String) });
        expect(retry).toEqual(first);
    });

    it('decides a request against the version on screen, and only where the server allows it', async () => {
        const request = absence({ absenceKind: 'PAID_LEAVE', absenceStatus: 'REQUESTED', can: { decide: true, cancel: false, readMedical: false, changeRecord: true } });
        api.stored.set(ABSENCES, { items: [request], nextCursor: null });
        open('absences');
        fireEvent.click(screen.getByText('Mila Georgieva'));
        expect(byId('hr-absence-cancel')).toBeNull();
        api.answers.push({ status: 200 });
        click('hr-absence-reject');
        confirm('Reject absence');
        await settle();
        expect(api.sent).toEqual([{ url: '/api/t/acme/erp/hr/absences/a-1/decision', method: 'POST', body: { approve: false, expectedVersion: 4 } }]);
        expect(api.reread).toContain(ABSENCES);
    });
});

describe('the month for payroll', () => {
    it('shows what is in the way, by person and day, and offers no approval even if the server would', () => {
        api.stored.set(
            MONTH,
            month({
                blockers: [
                    { employmentId: 'e-1', employmentNumber: 'E-0001', code: 'DAY_UNACCOUNTED', day: '2027-02-09' },
                    { employmentId: 'e-1', employmentNumber: 'E-0001', code: 'DAY_UNACCOUNTED', day: '2027-02-15' },
                    { employmentId: null, employmentNumber: null, code: 'SOMETHING_NEW', day: null },
                ] as MonthView['blockers'],
            }),
        );
        open('months');
        const items = within(screen.getByTestId('hr-month-blockers')).getAllByRole('listitem');
        expect(items).toHaveLength(2);
        expect(items[0].textContent).toMatch(/E-0001: A working day has no shift and no absence\..*9.*15/);
        expect(items[1].textContent).toContain('Something else needs settling');
        expect(byId('hr-month-approve')).toBeNull();
    });

    it('says who was to start and is not in the month, still offers approval, and says it again when asked', () => {
        api.stored.set(
            MONTH,
            month({
                warnings: [
                    { employmentId: 'e-9', employmentNumber: 'E-0009', code: 'HIRE_NOT_REGISTERED', day: '2027-02-10' },
                    { employmentId: 'e-8', employmentNumber: 'E-0008', code: 'HIRE_COPY_NOT_GIVEN', day: '2027-02-03' },
                ],
            }),
        );
        open('months');
        const items = within(screen.getByTestId('hr-month-warnings-list')).getAllByRole('listitem');
        expect(items[0].textContent).toMatch(/E-0009: The hire is not in the employment register yet\..*10/);
        expect(items[1].textContent).toMatch(/E-0008: .*has not been given their copy/);
        expect(screen.queryByTestId('hr-month-blockers')).toBeNull();
        click('hr-month-approve');
        expect(screen.getByRole('dialog').textContent).toContain('It leaves out whoever was to start by the end of the month');
    });

    it('offers no approval when nothing is in the way but the server says no', () => {
        api.stored.set(MONTH, month({ can: { approve: false, reopen: false } }));
        open('months');
        expect(screen.queryByTestId('hr-month-blockers')).toBeNull();
        expect(byId('hr-month-approve')).toBeNull();
    });

    it('says approval is paused and offers none', () => {
        api.stored.set(MONTH, month());
        open('months', { timeApprovalOpen: false });
        expect(byId('hr-month-paused')!.textContent).toContain('paused');
        expect(byId('hr-month-approve')).toBeNull();
    });

    it('withdraws approval when the server says it was paused meanwhile', async () => {
        api.stored.set(MONTH, month());
        open('months');
        expect(byId('hr-month-paused')).toBeNull();
        api.answers.push({ status: 409, reason: 'ERP_HR_MONTH_APPROVAL_PAUSED' });
        click('hr-month-approve');
        confirm('Approve month');
        await settle();
        expect(byId('hr-month-paused')).not.toBeNull();
        expect(byId('hr-month-approve')).toBeNull();
    });

    it('approves the contents on screen; when they moved, shows the new ones and approves those only when asked', async () => {
        api.stored.set(MONTH, month());
        open('months');
        api.answers.push({ status: 409, reason: 'ERP_HR_MONTH_PREVIEW_CHANGED' }, { status: 200 });
        api.stored.set(MONTH, month({ contentHash: 'hash-2', lines: [line({ minutes: 9660 })] }));
        click('hr-month-approve');
        confirm('Approve month');
        await settle();
        expect(api.sent).toHaveLength(1);
        expect(api.reread).toContain(MONTH);
        expect(byId('hr-month-notice')!.textContent).toContain('nothing was approved');
        expect(screen.getByText('161 h')).toBeTruthy();
        click('hr-month-approve');
        confirm('Approve month');
        await settle();
        expect(api.sent.map((s) => s.body)).toEqual([
            { expectedRevision: 0, contentHash: 'hash-1' },
            { expectedRevision: 0, contentHash: 'hash-2' },
        ]);
        expect(api.sent[1].url).toBe('/api/t/acme/erp/hr/months/2027-02/approval');
    });

    it('reopens an approved month with a reason, against its version', async () => {
        api.stored.set(MONTH, month({ state: 'APPROVED', revision: 1, version: 2, approvedAt: '2027-03-02T09:00:00.000Z', approvedByName: 'Bo Ivanov', can: { approve: false, reopen: true } }));
        open('months', { timeApprovalOpen: false });
        // A settled month is not waiting on the paused approval.
        expect(byId('hr-month-paused')).toBeNull();
        click('hr-month-reopen');
        click('hr-month-reopen-submit');
        await settle();
        expect(api.sent).toEqual([]);
        fireEvent.change(screen.getByTestId('hr-month-cause'), { target: { value: 'LATE_ABSENCE' } });
        api.answers.push({ status: 200 });
        click('hr-month-reopen-submit');
        await settle();
        expect(api.sent).toEqual([
            { url: '/api/t/acme/erp/hr/months/2027-02/reopen', method: 'POST', body: { expectedVersion: 2, reopenCause: 'LATE_ABSENCE' } },
        ]);
    });
});
