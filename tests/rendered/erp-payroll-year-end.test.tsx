/** @jest-environment jsdom */
/**
 * The year end of payroll (Inflect Business P32.3): who is settled and what is
 * owed, what a person types and what is asked only when payroll leaves it open,
 * the second person's ticks, what became of the money, and the statement.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';
import { language } from '../helpers/erp-payroll-screens';
import { DONATION_CODES, NO_MONTHLY_RELIEF, STATEMENT_BLOCKERS, STATEMENT_WARNINGS, UNTAXED_SORTS, YEAR_BLOCKERS, YEAR_DISCARD_CODES, YEAR_RELIEFS, YEAR_WARNINGS } from '@/lib/erp/hr/year-end/contract';
import { yearDays } from '@/lib/erp/hr/year-end/rules';
import type { YearOverview, YearPersonRow, YearPersonView, YearSettlementView, YearStatementView } from '@/app-layer/usecases/erp/hr/year-end/views';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-payroll-screens').payrollIntlDouble);
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-payroll-screens').recordedNavigationDouble);
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
jest.mock('@/lib/hooks/use-tenant-swr', () => jest.requireActual('../helpers/erp-payroll-screens').swrOrErrorDouble);
jest.mock('@/components/ui/combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').comboboxDouble);
jest.mock('@/components/ui/date-picker/date-picker', () => jest.requireActual('../helpers/erp-hr-time-doubles').datePickerDouble);
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { YearView } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/year/YearView';

const API = '/api/t/acme/erp/hr/year-end';
const OVERVIEW = '/erp/hr/year-end/overview?bookId=b-1&taxYear=2026';
const PERSON = '/erp/hr/year-end/people/p-1?bookId=b-1&taxYear=2026';
const SETTLEMENT = '/erp/hr/year-end/settlements/s-1';
const STATEMENT = '/erp/hr/year-end/statements/f-1';
const NOW = '2027-01-10T09:00:00.000Z';
const byId = (id: string) => document.getElementById(id);
const press = async (id: string) => {
    fireEvent.click(byId(id)!);
    await settle();
};
const type = (id: string, value: string) => fireEvent.change(byId(id)!, { target: { value } });
const choose = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const openPerson = async (name = 'Mila Georgieva') => {
    fireEvent.click(within(screen.getByTestId('erp-year-end-people-table')).getByText(name));
    await settle();
};

const payroll = { taxableMinor: 2_220_000, contributionsMinor: 305_916, taxMinor: 191_408, sickPayMinor: 0, untaxedSickPayMinor: 0, exemptMinor: 0, vouchersMinor: 0, reliefs: NO_MONTHLY_RELIEF, typedReliefMinor: 0 };
const row = (over: Partial<YearPersonRow> = {}): YearPersonRow => ({ employeeId: 'p-1', name: 'Mila Georgieva', state: 'NOT_PREPARED', settlementId: null, mainEmployer: null, employedAtYearEnd: true, differenceMinor: null, movedMinor: null, own: false, ...over });
const NO_DUTIES = { withholdMinor: 0, refundMinor: 0, settleBy: '2027-01-31', payBy: '2027-02-25', declare: null, setOff: [], waitingMinor: 0 };
const overview = (over: Partial<YearOverview> = {}): YearOverview => ({ bookId: 'b-1', taxYear: 2026, rulesKnown: true, formPublished: true, days: yearDays(2026), people: [row()], duties: NO_DUTIES, statements: [], can: { prepare: true, prepareStatement: true }, ...over });
const personView = (over: Partial<YearPersonView> = {}): YearPersonView => ({ employeeId: 'p-1', name: 'Mila Georgieva', taxYear: 2026, statutoryName: 'Мила Петрова Георгиева', employedAtYearEnd: true, payroll, lastFacts: null, can: { prepare: true }, ...over });
const facts = {
    firstName: 'Мила', middleName: 'Петрова', familyName: 'Георгиева', mainEmployer: true, statementReference: 'Folder 7', debts: 'NONE' as const, debtsPaperOn: '2026-12-10', capacity: null, insurance: null, lifeHealth: null, retirement: null, donations: null,
    children: { count: 1, paperOn: '2026-12-10' }, disabledChildren: null, otherEmployers: [], untaxed: [], typedReliefs: null, sickPay: null, rounding: 'EXACT' as const,
};
const settlement = (over: Partial<YearSettlementView> = {}): YearSettlementView => ({
    id: 's-1', bookId: 'b-1', employeeId: 'p-1', name: 'Mila Georgieva', taxYear: 2026, revision: 1, status: 'PREPARED', version: 1, contentHash: 'a'.repeat(64), facts,
    figures: {
        mainEmployer: true, incomes: [{ employerId: '123456786', name: 'Synthetic', taxableMinor: 2_220_000, contributionsMinor: 305_916, abroadMinor: 0, taxMinor: 191_408, capacityMinor: 0, insuranceMinor: 0, lifeHealthMinor: 0 }],
        untaxed: [], monthly: NO_MONTHLY_RELIEF, donationsWithheld: { '01': 0, '02': 0, '03': 0 }, withheldMinor: 191_408, payroll,
        settled: { baseMinor: 1_914_084, reliefs: { capacity: 0, insurance: 0, lifeHealth: 0, retirement: 0, children: 306_775, disabledChildren: 0 }, donations: { '01': 0, '02': 0, '03': 0 }, reducedBaseMinor: 1_607_309, taxMinor: 160_731, differenceMinor: -30_677 },
    },
    warningCodes: ['ROUNDING_NOT_CONFIRMED'], acceptedWarnings: [], preparedByName: 'Petya Ivanova', preparedAt: NOW, decidedByName: null, decidedAt: null, discardCode: null, outdated: false, difference: null,
    can: { approve: true, discard: true, recordDifference: false, certificate: false }, ...over,
});
const statement = (over: Partial<YearStatementView> = {}): YearStatementView => ({
    id: 'f-1', sequence: 1, status: 'PREPARED', peopleCount: 1, preparedAt: NOW, result: null, resultReference: null, resultOn: null, bookId: 'b-1', taxYear: 2026, version: 1, contentHash: 'b'.repeat(64),
    warningCodes: ['FORM_NOT_CONFIRMED'], acceptedWarnings: [], preparedByName: 'Petya Ivanova', decidedByName: null,
    people: [{ employeeId: 'p-1', name: 'Мила Петрова Георгиева', code: 0, mainEmployer: true, incomeMinor: 2_220_000, contributionsMinor: 305_916, taxMinor: 191_408, differenceMinor: -30_677, movedMinor: -30_677 }],
    totals: { incomeMinor: 2_220_000, contributionsMinor: 305_916, taxMinor: 191_408, untaxedMinor: 0 }, files: [], can: { approve: true, discard: true, writeFile: false, recordResult: false }, ...over,
});
const show = (o = overview()) => {
    api.stored.set(OVERVIEW, o);
    render(<YearView bookId="b-1" today="2027-01-10" />);
};

beforeEach(() => {
    language.now = 'en';
    resetApi('/t/acme/erp/hr/payroll?view=year');
});

it('has words in both languages for every code the server can send', () => {
    for (const all of [en, bg]) {
        const y = all.modules.erp.payrollYear;
        expect(Object.keys(y.finding).sort()).toEqual([...YEAR_BLOCKERS, ...YEAR_WARNINGS].sort());
        expect(Object.keys(y.relief).sort()).toEqual([...YEAR_RELIEFS].sort());
        expect(Object.keys(y.donation).sort()).toEqual([...DONATION_CODES].sort());
        expect(Object.keys(y.untaxed).sort()).toEqual([...UNTAXED_SORTS].sort());
        expect(Object.keys(y.discard.code).sort()).toEqual([...YEAR_DISCARD_CODES].sort());
        expect(Object.keys(y.statement.gap).sort()).toEqual([...STATEMENT_BLOCKERS].sort());
        expect(Object.keys(y.statement.warning).sort()).toEqual([...STATEMENT_WARNINGS].sort());
    }
});

describe('the year', () => {
    it('opens on the year that is over, and says that its form is not confirmed', () => {
        show();
        expect(screen.getByTestId('erp-year-end-year')).toHaveValue('2026');
        expect(byId('erp-year-end-form')).toHaveTextContent('had published no separate form for 2026');
        expect(byId('erp-year-end-duties')).toBeNull();
    });
    it('says what is owed and that nothing of it is booked, paid or declared', () => {
        language.now = 'bg';
        const people = [row({ settlementId: 's-1', state: 'APPROVED', mainEmployer: true, differenceMinor: -30_677 })];
        show(overview({
            people,
            duties: { ...NO_DUTIES, withholdMinor: 1_200, refundMinor: 30_677, declare: { paymentCode: '9', month: '2026-12', taxMinor: 1_200, dueOn: '2027-02-25' }, setOff: [{ month: '2027-01', taxMinor: 15_000, setOffMinor: 15_000, payMinor: 0 }], waitingMinor: 15_677 },
        }));
        expect(byId('erp-year-end-duties-own')).toHaveTextContent('не прави нищо друго с тях');
        expect(byId('erp-year-end-declare')).toHaveTextContent('код 9 за вид плащане');
        expect(byId('erp-year-end-set-off')).toHaveTextContent('156,77');
        expect(screen.getByTestId('erp-year-end-people-table')).toHaveTextContent('Разликата не е отчетена');
        expect(document.body.textContent).not.toContain('undefined');
    });
    it('offers nothing for a year the law\'s amounts are not known for', () => {
        show(overview({ rulesKnown: false, formPublished: false, can: { prepare: false, prepareStatement: false } }));
        expect(byId('erp-year-end-no-rules')).not.toBeNull();
        expect(byId('erp-year-statement-prepare-open')).toBeNull();
    });
});

describe('settling one person', () => {
    it('asks for what payroll cannot know, and sends the amounts in cents', async () => {
        api.stored.set(PERSON, personView({ payroll: { ...payroll, sickPayMinor: 8_000, exemptMinor: 5_000 } }));
        show();
        await openPerson();
        await press('erp-year-prepare-open');
        // The name comes from the document, split for a person to check.
        expect([byId('erp-year-firstName'), byId('erp-year-middleName'), byId('erp-year-familyName')].map((e) => (e as HTMLInputElement).value)).toEqual(['Мила', 'Петрова', 'Георгиева']);
        await press('erp-year-prepare-submit');
        expect(byId('erp-year-prepare-error')).toHaveTextContent('Say whether this was the main employer.');
        expect(byId('erp-year-relief-children')).toBeNull();
        choose('erp-year-main', 'YES');
        type('erp-year-reference', 'Folder 7');
        await press('erp-year-relief-insurance');
        type('erp-year-insurance-amount', '12.345');
        await press('erp-year-prepare-submit');
        expect(byId('erp-year-prepare-error')).toHaveTextContent('Write each amount in euro');
        type('erp-year-insurance-amount', '120,50');
        choose('erp-year-insurance-paper', '2026-12-10');
        choose('erp-year-debts', 'NONE');
        choose('erp-year-debts-paper', '2026-12-10');
        choose('erp-year-sick-pay', 'TAXED');
        type('erp-year-untaxed-109', '50');
        choose('erp-year-rounding', 'EXACT');
        await press('erp-year-other-add');
        await press('erp-year-prepare-submit');
        expect(byId('erp-year-prepare-error')).toHaveTextContent('Each other employer needs');
        await press('erp-year-other-0-remove');
        api.answers.push({ status: 201, body: { id: 's-1' } });
        await press('erp-year-prepare-submit');
        expect(api.sent).toEqual([{
            url: `${API}/settlements`, method: 'POST',
            body: {
                bookId: 'b-1', taxYear: 2026, employeeId: 'p-1', commandId: expect.any(String),
                facts: { ...facts, children: null, insurance: { amountMinor: 12_050, paperOn: '2026-12-10' }, sickPay: 'TAXED', untaxed: [{ code: '109', amountMinor: 5_000 }] },
            },
        }]);
        expect(api.reread).toContain(OVERVIEW);
    });
    it('sends nothing of a main employer\'s for another one, and lists what the server found', async () => {
        api.stored.set(PERSON, personView({ lastFacts: facts }));
        show();
        await openPerson();
        await press('erp-year-prepare-open');
        choose('erp-year-main', 'NO');
        expect(byId('erp-year-rounding')).toBeNull();
        global.fetch = (async (url: string, init?: RequestInit) => {
            api.sent.push({ url, method: 'POST', body: JSON.parse(String(init?.body)) });
            const found = [{ code: 'RUN_WAITING', severity: 'BLOCKER' }, { code: 'RELIEF_PAPER_MISSING', severity: 'BLOCKER', about: 'donations' }, { code: 'RELIEF_LIMITED', severity: 'WARNING' }, { code: 'UNHEARD_OF', severity: 'BLOCKER' }];
            return { ok: false, status: 409, json: async () => ({ error: { message: 'Not yet.', details: { reason: 'ERP_YEAR_BLOCKED', findings: found } } }) } as Response;
        }) as typeof fetch;
        await press('erp-year-prepare-submit');
        expect(api.sent[0].body.facts).toMatchObject({ mainEmployer: false, children: null, debts: null, debtsPaperOn: null, rounding: null });
        const items = [...byId('erp-year-prepare-blockers')!.querySelectorAll('li')].map((li) => li.textContent);
        expect(items).toEqual([en.modules.erp.payrollYear.finding.RUN_WAITING, `Donations: ${en.modules.erp.payrollYear.finding.RELIEF_PAPER_MISSING}`]);
    });
    it('approves only with every warning ticked, on the figures shown', async () => {
        api.stored.set(SETTLEMENT, settlement());
        show(overview({ people: [row({ settlementId: 's-1', state: 'PREPARED', mainEmployer: true, differenceMinor: -30_677 })] }));
        await openPerson();
        expect(byId('erp-year-difference')).toHaveTextContent('€306.77 to give back');
        // One waits already, so another is not offered.
        expect(byId('erp-year-prepare-open')).toBeNull();
        await press('erp-year-approve-open');
        expect(byId('erp-year-stated')).toHaveTextContent('Folder 7');
        await press('erp-year-approve-submit');
        expect(api.sent).toEqual([]);
        await press('erp-year-accept-ROUNDING_NOT_CONFIRMED');
        api.answers.push({ status: 200, body: {} });
        await press('erp-year-approve-submit');
        expect(api.sent).toEqual([{ url: `${API}/settlements/s-1/approve`, method: 'POST', body: { expectedVersion: 1, contentHash: 'a'.repeat(64), acceptedWarnings: ['ROUNDING_NOT_CONFIRMED'] } }]);
    });
    it('offers nobody a step on their own year', async () => {
        api.stored.set(SETTLEMENT, settlement({ can: { approve: false, discard: false, recordDifference: false, certificate: false }, status: 'APPROVED' }));
        show(overview({ people: [row({ settlementId: 's-1', state: 'APPROVED', own: true })] }));
        await openPerson();
        expect(byId('erp-year-person-own')).not.toBeNull();
        expect(byId('erp-year-person-acts')).toBeNull();
    });
    it('records part of a refund as money given back, and nothing as nothing', async () => {
        api.stored.set(SETTLEMENT, settlement({ status: 'APPROVED', version: 2, can: { approve: false, discard: false, recordDifference: true, certificate: false } }));
        show(overview({ people: [row({ settlementId: 's-1', state: 'APPROVED', differenceMinor: -30_677 })] }));
        await openPerson();
        await press('erp-year-difference-open');
        choose('erp-year-money-became', 'PART');
        type('erp-year-money-amount', '100');
        type('erp-year-money-reference', 'Payslip 1');
        api.answers.push({ status: 200, body: {} });
        await press('erp-year-money-submit');
        await press('erp-year-difference-open');
        choose('erp-year-money-became', 'NONE');
        await press('erp-year-money-submit');
        expect(byId('erp-year-money-error')).toHaveTextContent('If nothing was done, say why.');
        type('erp-year-money-reference', 'She left the country');
        api.answers.push({ status: 200, body: {} });
        await press('erp-year-money-submit');
        expect(api.sent.map((s) => s.body)).toEqual([
            { expectedVersion: 2, movedMinor: -10_000, movedOn: '2027-01-10', reference: 'Payslip 1' },
            { expectedVersion: 2, movedMinor: 0, movedOn: null, reference: 'She left the country' },
        ]);
    });
});

describe('the yearly statement', () => {
    const line = { id: 'f-1', sequence: 1, status: 'PREPARED' as const, peopleCount: 1, preparedAt: NOW, result: null, resultReference: null, resultOn: null };
    it('names the people it waits for', async () => {
        show();
        await press('erp-year-statement-prepare-open');
        global.fetch = (async () => ({
            ok: false, status: 409, json: async () => ({ error: { message: 'Not ready.', details: { reason: 'ERP_YEAR_STATEMENT_BLOCKED', gaps: [{ code: 'NOT_SETTLED', employeeId: 'p-1', name: 'Mila Georgieva' }, { code: 'DIFFERENCE_NOT_RECORDED', employeeId: 'p-2', name: null }] } } }),
        }) as Response) as unknown as typeof fetch;
        await press('erp-year-statement-prepare-submit');
        expect([...byId('erp-year-statement-gaps')!.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Mila Georgieva: no approved settlement', 'Name not available: the difference is not recorded']);
    });
    it('is approved on its sums, saved as a file once and answered', async () => {
        api.stored.set(STATEMENT, statement());
        show(overview({ statements: [line], can: { prepare: true, prepareStatement: false } }));
        await press('erp-year-statement-1');
        expect(byId('erp-year-statement-incomeMinor')).toHaveTextContent('€22,200.00');
        expect(byId('erp-year-statement-people')).toHaveTextContent('€306.77 to give back');
        await press('erp-year-statement-approve-open');
        await press('erp-year-accept-FORM_NOT_CONFIRMED');
        api.stored.set(STATEMENT, statement({ status: 'APPROVED', version: 2, can: { approve: false, discard: false, writeFile: true, recordResult: false } }));
        api.answers.push({ status: 200, body: {} });
        await press('erp-year-statement-approve-submit');
        expect(api.sent[0].body).toEqual({ expectedVersion: 1, contentHash: 'b'.repeat(64), acceptedWarnings: ['FORM_NOT_CONFIRMED'] });
        api.answers.push({ status: 409, reason: 'ERP_YEAR_FORM_NOT_PUBLISHED', message: 'No form.' });
        await press('erp-official-write-SPR73_6');
        expect(api.sent[1]).toMatchObject({ url: `${API}/statements/f-1/file`, method: 'POST' });
        expect(byId('erp-official-refused')).toHaveTextContent('No form.');
    });
    it('records the agency\'s answer to the whole file', async () => {
        const file = { id: 'o-1', name: 'SPR73_6.xml', producedAt: NOW, producedByName: 'Petya Ivanova', sha256: 'c'.repeat(64), layoutAccepted: false };
        api.stored.set(STATEMENT, statement({ status: 'APPROVED', version: 2, files: [file] as unknown as YearStatementView['files'], can: { approve: false, discard: false, writeFile: true, recordResult: true } }));
        show(overview({ statements: [{ ...line, status: 'APPROVED' }] }));
        await press('erp-year-statement-1');
        expect(byId('erp-official-write-SPR73_6')).toBeNull();
        await press('erp-year-statement-result-open');
        choose('erp-year-statement-result-what', 'REFUSED');
        type('erp-year-statement-result-reference', 'SYN-1');
        api.answers.push({ status: 200, body: {} });
        await press('erp-year-statement-result-submit');
        expect(api.sent[0]).toEqual({ url: `${API}/statements/f-1/result`, method: 'POST', body: { expectedVersion: 2, result: 'REFUSED', reference: 'SYN-1', resultOn: '2027-01-10' } });
    });
});
