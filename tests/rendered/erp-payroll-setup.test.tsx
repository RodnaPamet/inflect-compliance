/** @jest-environment jsdom */
/**
 * What a pay run stands on (Inflect Business P23): the legal rates somebody
 * confirms, the employer's figures one person enters and another decides, the
 * accounts, and each person's insurance details and additions.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';
import { language } from '../helpers/erp-payroll-screens';
import { PAYROLL_POSTING_ROLES } from '@/lib/erp/payroll/posting';
import { PAYROLL_RULESETS } from '@/lib/erp/payroll/rulesets';
import { TAX_DAY_RULES } from '@/lib/erp/tax-days';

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

import { AccountsPanel } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/setup/AccountsPanel';
import { EmployerPanel } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/setup/EmployerPanel';
import { RulesPanel } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/setup/RulesPanel';
import { ReliefsSection } from '@/app/t/[tenantSlug]/(app)/erp/hr/[employmentId]/ReliefsSection';
import { PayrollDetailsSection } from '@/app/t/[tenantSlug]/(app)/erp/hr/[employmentId]/PayrollDetailsSection';

const API = '/api/t/acme/erp/hr/payroll';
const byId = (id: string) => document.getElementById(id);
const press = async (id: string) => {
    fireEvent.click(byId(id)!);
    await settle();
};
const type = (id: string, value: string) => fireEvent.change(byId(id)!, { target: { value } });
const choose = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const NOW = '2026-07-01T09:00:00.000Z';

beforeEach(() => {
    language.now = 'en';
    resetApi('/t/acme/erp/hr/payroll');
});

describe('the legal rates', () => {
    const rules = PAYROLL_RULESETS[0];
    const PATH = '/erp/hr/payroll/rules?bookId=b-1';
    const taxDays = { rules: TAX_DAY_RULES, rulesetHash: 'e'.repeat(64), latestReview: null, approved: false };
    const viewOf = (over = {}, review = true) => ({ bookId: 'b-1', can: { review }, taxDays, rulesets: [{ rules, rulesetHash: 'c'.repeat(64), latestReview: null, approved: false, ...over }] });

    it('says that nobody confirmed them and records a review of exactly these figures', async () => {
        api.stored.set(PATH, viewOf());
        render(<RulesPanel bookId="b-1" />);
        expect(byId('erp-payroll-rules')).toHaveTextContent('An accountant has not confirmed these figures');
        await press(`erp-payroll-rules-${rules.code}-review`);
        await press('erp-payroll-review-submit');
        expect(byId('erp-payroll-review-error')).toHaveTextContent('Choose a conclusion.');
        await press('erp-payroll-review-APPROVED');
        type('erp-payroll-review-evidence', 'Letter of 1 July');
        api.answers.push({ status: 201, body: {} });
        await press('erp-payroll-review-submit');
        expect(api.sent).toEqual([
            { url: `${API}/rules`, method: 'POST', body: { bookId: 'b-1', rulesetCode: rules.code, rulesetHash: 'c'.repeat(64), verdict: 'APPROVED', evidenceReference: 'Letter of 1 July' } },
        ]);
    });

    it('offers no review where the server does not', () => {
        api.stored.set(PATH, viewOf({ approved: true }, false));
        render(<RulesPanel bookId="b-1" />);
        expect(byId(`erp-payroll-rules-${rules.code}-review`)).toBeNull();
        expect(byId('erp-payroll-rules')).not.toHaveTextContent('has not confirmed');
    });

    it('shows what 2027 brought, and nothing of it beside the rules of 2026', () => {
        const year = PAYROLL_RULESETS.find((r) => r.code === 'BG-2027-01-R2')!;
        api.stored.set(PATH, { ...viewOf(), rulesets: [{ rules, rulesetHash: 'c'.repeat(64), latestReview: null, approved: false }, { rules: year, rulesetHash: 'f'.repeat(64), latestReview: null, approved: false }] });
        render(<RulesPanel bookId="b-1" />);
        const card = (code: string) => byId(`erp-payroll-rules-${code}`)!.closest('section')!;
        for (const text of ['660.00', '3.98', '2,400.00', '416.66', '833.33', '1,250.00', '1,000.00', '440.00', '102.26', '7%']) {
            expect(card('BG-2027-01-R2')).toHaveTextContent(text);
            expect([text, card(rules.code).textContent!.includes(text)]).toEqual([text, false]);
        }
    });

    it('records a review of what happens to a day off, by its own figures', async () => {
        api.stored.set(PATH, viewOf());
        render(<RulesPanel bookId="b-1" />);
        await press(`erp-payroll-rules-${TAX_DAY_RULES.code}-review`);
        await press('erp-payroll-review-REJECTED');
        type('erp-payroll-review-evidence', 'The 25th moves as well');
        api.answers.push({ status: 201, body: {} });
        await press('erp-payroll-review-submit');
        expect(api.sent[0].body).toEqual({ bookId: 'b-1', rulesetCode: TAX_DAY_RULES.code, rulesetHash: 'e'.repeat(64), verdict: 'REJECTED', evidenceReference: 'The 25th moves as well' });
    });
});

describe('what a person stated for tax reliefs', () => {
    const PATH = '/erp/hr/payroll/employments/e-1/reliefs';
    const statement = (over = {}) => ({
        id: 's-1', statementNumber: 1, effectiveFrom: '2027-01', children: [{ bornOn: '2015-03-09', disabled: false }], reducedCapacity: null, sourceReference: 'Statement of 4 January', replaced: false,
        recordedByName: 'Petya Ivanova', recordedAt: NOW, ...over,
    });
    const view = (over = {}) => ({ employmentId: 'e-1', employmentNumber: 'E-0001', latestNumber: 1, statements: [statement()], can: { record: true }, ...over });
    const TIMERS = ['setTimeout', 'setInterval', 'setImmediate', 'nextTick', 'queueMicrotask', 'clearTimeout', 'clearInterval', 'clearImmediate', 'performance', 'hrtime', 'requestAnimationFrame', 'cancelAnimationFrame'] as const;
    // The months on offer are counted from today.
    beforeEach(() => jest.useFakeTimers({ now: new Date('2027-02-08T09:00:00Z'), doNotFake: [...TIMERS] }));
    afterEach(() => jest.useRealTimers());

    it('says everything again, from the statement in force', async () => {
        api.stored.set(PATH, view());
        render(<ReliefsSection employmentId="e-1" />);
        await press('erp-hr-reliefs-record');
        expect(screen.getByTestId('erp-hr-reliefs-born-0')).toHaveValue('2015-03-09');
        await press('erp-hr-reliefs-add');
        type('erp-hr-reliefs-reference', 'Statement of 8 February');
        await press('erp-hr-reliefs-form-submit');
        expect(api.sent).toEqual([]); // the second birth day is missing
        choose('erp-hr-reliefs-born-1', '2026-12-30');
        await press('erp-hr-reliefs-disabled-1');
        choose('erp-hr-reliefs-from', '2027-01');
        await press('erp-hr-reliefs-capacity');
        choose('erp-hr-reliefs-through', '2027-06');
        api.answers.push({ status: 201, body: {} });
        await press('erp-hr-reliefs-form-submit');
        expect(api.sent).toEqual([{
            url: `/api/t/acme${PATH}`, method: 'POST',
            body: {
                effectiveFrom: '2027-01', children: [{ bornOn: '2015-03-09', disabled: false }, { bornOn: '2026-12-30', disabled: true }], reducedCapacity: { throughPeriod: '2027-06' },
                sourceReference: 'Statement of 8 February', expectedNumber: 1,
            },
        }]);
        expect(byId('erp-hr-reliefs-form')).toBeNull();
    });

    it('offers no month before the rules that give the reliefs, and nothing to somebody who only reads', async () => {
        api.stored.set(PATH, view({ statements: [], latestNumber: 0 }));
        const { unmount } = render(<ReliefsSection employmentId="e-1" />);
        await press('erp-hr-reliefs-record');
        const months = [...screen.getByTestId('erp-hr-reliefs-from').querySelectorAll('option')].map((o) => o.value).filter(Boolean);
        expect(months.length).toBeGreaterThan(0);
        expect(months.every((m) => m >= '2027-01' && m <= '2027-12')).toBe(true);
        unmount();
        api.stored.set(PATH, view({ can: { record: false }, statements: [statement({ id: 's-2', statementNumber: 2, children: [] }), statement({ replaced: true })] }));
        render(<ReliefsSection employmentId="e-1" />);
        expect(byId('erp-hr-reliefs-record')).toBeNull();
        expect(byId('erp-hr-reliefs')).toHaveTextContent('Petya Ivanova');
    });
});

describe("the employer's figures", () => {
    const PATH = '/erp/hr/payroll/profiles?bookId=b-1';
    const profile = (over = {}) => ({
        id: 'p-1', profileNumber: 1, status: 'DRAFT', contentHash: 'd'.repeat(64), preparedByName: 'Petya Ivanova', preparedAt: NOW, decidedByName: null, decidedAt: null, version: 1,
        can: { decide: false }, effectiveFrom: '2026-07', economicActivityCode: '62.01', workAccidentBp: 50, occupationFloors: { '4': '800.00' }, overtimeBp: 5000, holidayBp: 10000, nightPerHourMilli: 100000,
        sourceReference: 'State insurance budget law', ...over,
    });
    const show = () => render(<EmployerPanel bookId="b-1" today="2026-07-31" />);

    it('tells whoever entered them that somebody else decides', () => {
        api.stored.set(PATH, { bookId: 'b-1', profiles: [profile()], can: { propose: true } });
        show();
        expect(byId('erp-payroll-profile-1-waiting')).toHaveTextContent('other than Petya Ivanova');
        expect(byId('erp-payroll-profile-1-approve')).toBeNull();
    });

    it('decides on the version shown', async () => {
        api.stored.set(PATH, { bookId: 'b-1', profiles: [profile({ can: { decide: true } })], can: { propose: false } });
        show();
        expect(byId('erp-payroll-profile-open')).toBeNull();
        await press('erp-payroll-profile-1-approve');
        api.answers.push({ status: 200, body: {} });
        await press('erp-payroll-profile-decide-submit');
        expect(api.sent).toEqual([{ url: `${API}/profiles/p-1/decision`, method: 'POST', body: { expectedVersion: 1, decision: 'APPROVED' } }]);
    });

    it('starts from the last figures and names every problem the server found', async () => {
        api.stored.set(PATH, { bookId: 'b-1', profiles: [profile({ status: 'APPROVED' })], can: { propose: true } });
        show();
        await press('erp-payroll-profile-open');
        type('erp-payroll-profile-workAccident', '0,7');
        type('erp-payroll-profile-reference', 'Annex 2');
        api.answers.push({ status: 400, body: { error: { code: 'VALIDATION', message: 'Check the figures.', details: { reason: 'X', problems: ['FLOOR_BELOW_MINIMUM_WAGE'] } } } });
        await press('erp-payroll-profile-submit');
        expect(api.sent[0].body).toMatchObject({ workAccidentBp: 70, overtimeBp: 5000, occupationFloors: { '4': '800' }, effectiveFrom: '2026-07', sourceReference: 'Annex 2' });
        expect(byId('erp-payroll-profile-problems')).toHaveTextContent('below the minimum wage');
    });

    it('shows the amounts by law and fills them in only when asked', async () => {
        api.stored.set(PATH, { bookId: 'b-1', profiles: [profile({ status: 'APPROVED', economicActivityCode: '86.10', occupationFloors: { '4': '800.00' } })], can: { propose: true } });
        render(<EmployerPanel bookId="b-1" today="2027-01-31" />);
        await press('erp-payroll-profile-open');
        const typed = (group: string) => (byId(`erp-payroll-profile-floor-${group}`) as HTMLInputElement).value;
        expect(byId('erp-payroll-profile-published')).toHaveTextContent('table: 76, 84, 85');
        expect(document.body).toHaveTextContent('By law €996.00 to €1,235.00');
        expect(document.body).toHaveTextContent('By law €762.00.');
        expect([typed('1'), typed('4')]).toEqual(['', '800.00']);
        await press('erp-payroll-profile-use-published');
        // Group 1 depends on the kind of work, so it stays a person's to enter.
        expect([typed('1'), typed('2'), typed('4'), typed('9')]).toEqual(['', '879', '762', '660']);
        expect(api.sent).toEqual([]);
    });

    it('says so when it holds no amounts for the activity', async () => {
        api.stored.set(PATH, { bookId: 'b-1', profiles: [profile({ status: 'APPROVED' })], can: { propose: true } });
        show();
        await press('erp-payroll-profile-open');
        type('erp-payroll-profile-activityCode', '45.11');
        expect(byId('erp-payroll-profile-published')).toHaveTextContent('No published amounts');
        expect(byId('erp-payroll-profile-use-published')).toBeNull();
    });
});

describe('the accounts', () => {
    const PATH = '/erp/hr/payroll/posting-map?bookId=b-1';
    const account = (i: number) => ({ id: `a-${i}`, code: `60${i}`, label: `Account ${i}`, kind: 'POSTING' });
    const chart = PAYROLL_POSTING_ROLES.map((_, i) => account(i));
    const mapOf = (over = {}) => ({
        bookId: 'b-1', mapNumber: 3, restricted: true, preparedByName: 'Petya Ivanova', preparedAt: NOW, can: { set: true },
        accounts: Object.fromEntries(PAYROLL_POSTING_ROLES.map((role, i) => [role, { accountId: `a-${i}`, code: `60${i}`, label: `Account ${i}`, restricted: i === 0 }])), ...over,
    });

    it('asks for an account on every line before the first map', async () => {
        api.stored.set(PATH, mapOf({ mapNumber: 0, accounts: null, restricted: false, preparedByName: null, preparedAt: null }));
        api.stored.set('/erp/books/b-1/accounts', { items: chart, truncated: false });
        render(<AccountsPanel bookId="b-1" />);
        await press('erp-payroll-accounts-open');
        await press('erp-payroll-accounts-set-submit');
        expect(byId('erp-payroll-accounts-set-error')).toHaveTextContent('Choose an account for every line.');
        expect(api.sent).toEqual([]);
    });

    it('changes them on the map shown, and says which line a refusal is about', async () => {
        api.stored.set(PATH, mapOf());
        api.stored.set('/erp/books/b-1/accounts', { items: chart, truncated: false });
        render(<AccountsPanel bookId="b-1" />);
        expect(byId('erp-payroll-accounts-second-person')).not.toBeNull();
        await press('erp-payroll-accounts-open');
        const role = PAYROLL_POSTING_ROLES[1];
        choose(`erp-payroll-account-${role}`, 'a-0');
        api.answers.push({ status: 400, body: { error: { code: 'VALIDATION', message: 'That account cannot be used.', details: { reason: 'X', field: `accounts.${role}` } } } });
        await press('erp-payroll-accounts-set-submit');
        expect(api.sent[0]).toMatchObject({ url: `${API}/posting-map`, method: 'PUT', body: { bookId: 'b-1', expectedMapNumber: 3 } });
        expect((api.sent[0].body.accounts as Record<string, string>)[role]).toBe('a-0');
        expect(byId('erp-payroll-accounts-refused')).not.toBeNull();
    });
});

describe("a person's insurance details and additions", () => {
    const TERMS = '/erp/hr/payroll/employments/e-1/terms';
    const COMPONENTS = '/erp/hr/payroll/employments/e-1/components';
    const bonus = (over = {}) => ({
        id: 'c-1', componentKind: 'PERMANENT_ALLOWANCE', label: 'Team lead allowance', amount: '150.00', fromPeriod: '2026-05', toPeriod: null, withdrawn: false, sourceReference: 'Order 12', recordedByName: 'Petya Ivanova', recordedAt: NOW, version: 4, can: { end: true }, ...over,
    });
    const store = (over: { terms?: object; components?: object } = {}) => {
        api.stored.set(TERMS, { employmentId: 'e-1', employmentNumber: 'HR-0001', latestNumber: 0, terms: [], can: { record: true }, ...over.terms });
        api.stored.set(COMPONENTS, { employmentId: 'e-1', employmentNumber: 'HR-0001', components: [bonus()], truncated: false, can: { add: true }, ...over.components });
    };

    it('says that a pay run leaves the person out until they are recorded, and records them', async () => {
        store();
        render(<PayrollDetailsSection employmentId="e-1" />);
        expect(byId('erp-hr-pay-terms')).toHaveTextContent('so pay runs leave them out');
        await press('erp-hr-pay-terms-record');
        await press('erp-hr-pay-terms-form-submit');
        expect(byId('erp-hr-pay-terms-form-error')).toHaveTextContent('Choose when the person was born');
        choose('erp-hr-pay-terms-cohort', 'BORN_FROM_1960');
        type('erp-hr-pay-terms-reference', 'ID card');
        api.answers.push({ status: 201, body: {} });
        await press('erp-hr-pay-terms-form-submit');
        expect(api.sent[0]).toMatchObject({ url: `/api/t/acme${TERMS}`, body: { workerKind: 'STANDARD', labourCategory: 'III', pensionCohort: 'BORN_FROM_1960', sourceReference: 'ID card', expectedNumber: 0 } });
    });

    it('offers neither to somebody who only reads', () => {
        store({ terms: { can: { record: false } }, components: { components: [bonus({ can: { end: false } })], can: { add: false } } });
        render(<PayrollDetailsSection employmentId="e-1" />);
        expect(byId('erp-hr-pay-terms-record')).toBeNull();
        expect(byId('erp-hr-pay-component-add')).toBeNull();
        expect(screen.queryByRole('button', { name: 'End Team lead allowance' })).toBeNull();
        expect(byId('erp-hr-pay-components')).toHaveTextContent('150.00');
    });

    it('adds one once, however often it is sent', async () => {
        store();
        render(<PayrollDetailsSection employmentId="e-1" />);
        await press('erp-hr-pay-component-add');
        const kind = screen.getByTestId('erp-hr-pay-component-kind').querySelectorAll('option')[1].value;
        choose('erp-hr-pay-component-kind', kind);
        type('erp-hr-pay-component-label', 'July bonus');
        type('erp-hr-pay-component-amount', '250,5');
        type('erp-hr-pay-component-reference', 'Order 14');
        api.answers.push('lost', { status: 200, body: {} });
        await press('erp-hr-pay-component-form-submit');
        await press('erp-hr-pay-component-form-submit');
        expect(api.sent).toHaveLength(2);
        expect(api.sent[0].body).toMatchObject({ componentKind: kind, label: 'July bonus', amount: '250.5', toPeriod: null });
        expect(api.sent[0].body.commandId).toBeTruthy();
        expect(api.sent[1].body).toEqual(api.sent[0].body);
        expect(byId('erp-hr-pay-component-form')).toBeNull();
    });

    it('ends one on the version shown', async () => {
        store();
        render(<PayrollDetailsSection employmentId="e-1" />);
        fireEvent.click(screen.getByRole('button', { name: 'End Team lead allowance' }));
        await settle();
        choose('erp-hr-pay-component-last', '2026-05');
        api.answers.push({ status: 200, body: {} });
        await press('erp-hr-pay-component-end-submit');
        expect(api.sent[0]).toMatchObject({ url: `${API}/components/c-1/end`, body: { employmentId: 'e-1', expectedVersion: 4, toPeriod: '2026-05' } });
    });
});
