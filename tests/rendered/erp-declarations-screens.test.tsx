/** @jest-environment jsdom */
/**
 * An employer's declarations and one declaration (Inflect Business P24): what
 * is offered and what is not, how each state reads, what a stale refusal and a
 * lost answer do, and the filing as a person records it.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';
import { eur, failing, language, pushed } from '../helpers/erp-payroll-screens';
import { attemptOf, BOOKS, bothForms, declarationOf, declarationSummary, IVAN, MILA, NO_STEP } from '../helpers/erp-declaration-screens';
import { bindDateLocale } from '@inflect/ui/lib/format-date';
import type { AttemptStatus } from '@/lib/erp/declarations/contract';
import type { DeclarationTab } from '@/app/t/[tenantSlug]/(app)/erp/hr/declarations/[declarationId]/tabs';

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

import { DeclarationsClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/declarations/DeclarationsClient';
import { DeclarationClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/declarations/[declarationId]/DeclarationClient';

const LIST = '/erp/hr/declarations?bookId=b-1';
const EMPLOYER = '/erp/hr/declarations/employer?bookId=b-1';
const PATH = '/erp/hr/declarations/d-1';
const NOTICE = 'a'.repeat(64);
const byId = (id: string) => document.getElementById(id);
const press = async (id: string) => {
    fireEvent.click(byId(id)!);
    await settle();
};
const type = (id: string, value: string) => fireEvent.change(byId(id)!, { target: { value } });
const pick = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const showList = () => render(<DeclarationsClient books={BOOKS as never} initialBookId="b-1" initialFilters={{}} initial={null} today="2026-08-12" />);
const show = (initialTab: DeclarationTab = 'overview', viewer = { treasury: true }) => render(<DeclarationClient declarationId="d-1" viewer={viewer} initialTab={initialTab} today="2026-08-12" />);
const listed = (over = {}, page = {}) => api.stored.set(LIST, { items: [declarationSummary(over)], nextCursor: null, can: { prepare: true }, ...page });

beforeEach(() => {
    language.now = 'en';
    bindDateLocale('en');
    failing.clear();
    pushed.length = 0;
    resetApi('/t/acme/erp/hr/declarations');
    api.stored.set(EMPLOYER, { bookId: 'b-1', activityRow: '12', version: 1 });
});

describe('the list', () => {
    it.each([
        [{ dueOn: '2026-08-01' }, 'Late'],
        [{ status: 'APPROVED' as const, numbered: true, dueOn: '2026-08-01' }, 'Incoming number recorded'],
        [{ blockerCount: 2 }, '2'],
    ])('reads %j as %s', (over, words) => {
        listed(over);
        showList();
        expect(screen.getByTestId('erp-declarations-table')).toHaveTextContent(words);
        if ('numbered' in over) {
            expect(screen.getByTestId('erp-declarations-table')).not.toHaveTextContent('Accepted');
            expect(screen.getByTestId('erp-declarations-table')).not.toHaveTextContent('Late');
        }
    });

    it('offers no new declaration to somebody who only reads, and says who mends the employer', () => {
        listed({}, { can: { prepare: false } });
        api.stored.set(EMPLOYER, { bookId: 'b-1', activityRow: null, version: null });
        showList();
        expect(byId('erp-declaration-new')).toBeNull();
        expect(byId('erp-declarations-employer-edit')).toBeNull();
        expect(byId('erp-declarations-employer-missing')).not.toBeNull();
    });

    it('prepares last month, and sends the same command again after a lost answer', async () => {
        listed();
        showList();
        await press('erp-declaration-new');
        expect(screen.getByTestId('erp-declaration-prepare-month')).toHaveValue('2026-07');
        api.answers.push('lost', 'lost', { status: 201, body: { id: 'd-9' } });
        await press('erp-declaration-prepare-submit');
        expect(byId('erp-declaration-prepare-no-answer')).not.toBeNull();
        await press('erp-declaration-prepare-submit');
        pick('erp-declaration-prepare-kind', 'TAX');
        await press('erp-declaration-prepare-submit');
        const [first, again, other] = api.sent.map((s) => s.body);
        expect(first).toMatchObject({ bookId: 'b-1', declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-07' });
        expect(again).toEqual(first);
        expect(other.commandId).not.toBe(first.commandId);
        expect(pushed).toEqual(['/t/acme/erp/hr/declarations/d-9']);
    });

    it('opens the unfinished one a refusal names', async () => {
        listed();
        showList();
        await press('erp-declaration-new');
        api.answers.push({ status: 409, body: { error: { code: 'CONFLICT', message: 'One is open.', details: { reason: 'ERP_DECLARATION_OPEN', declarationId: 'd-4' } } } });
        await press('erp-declaration-prepare-submit');
        await press('erp-declaration-prepare-existing');
        expect(pushed).toEqual(['/t/acme/erp/hr/declarations/d-4']);
    });
});

describe('one declaration', () => {
    it('says what stops a draft, about whom, and where it is mended', async () => {
        api.stored.set(PATH, declarationOf({
            blockerCount: 2, can: { ...NO_STEP, discard: true },
            findings: [
                { code: 'IDENTITY_MISSING', severity: 'BLOCKER', liability: null, person: MILA },
                { code: 'NAME_NOT_DIVIDED', severity: 'BLOCKER', liability: null, person: IVAN },
            ],
        }));
        show();
        const identity = screen.getByTestId('finding-IDENTITY_MISSING');
        expect(identity).toHaveTextContent('The personal number is not entered.');
        expect(identity.querySelector('a')).toHaveAttribute('href', '/t/acme/erp/hr/e-1');
        expect(byId('erp-declaration-name-open-e-2')).not.toBeNull();
        expect(byId('erp-declaration-open-submit')).toBeNull();
        // Putting it aside is half of mending it: the other half is offered at once.
        await press('erp-declaration-open-discard');
        pick('erp-declaration-discard-code', 'SOURCE_CHANGED');
        api.answers.push({ status: 200, body: { id: 'd-1' } });
        await press('erp-declaration-discard-submit');
        expect(api.sent[0]).toEqual({ url: `/api/t/acme${PATH}/discard`, method: 'POST', body: { expectedVersion: 3, discardCode: 'SOURCE_CHANGED' } });
        expect(byId('erp-declaration-prepare')).not.toBeNull();
    });

    it('approves the content shown and each warning by name', async () => {
        api.stored.set(PATH, declarationOf({
            status: 'PENDING_APPROVAL', warningCodes: ['PERSON_LEFT_OUT'], can: { ...NO_STEP, approve: true },
            findings: [{ code: 'PERSON_LEFT_OUT', severity: 'WARNING', liability: null, person: IVAN }],
        }));
        show();
        await press('erp-declaration-open-approve');
        expect(byId('erp-declaration-approve-holds')).toHaveTextContent(eur(51240));
        expect(byId('erp-declaration-approve-warnings')).toHaveTextContent('Ivan Petrov');
        await press('erp-declaration-approve-submit');
        expect(byId('erp-declaration-approve-error')).toHaveTextContent('Tick every point first.');
        await press('erp-declaration-accept-PERSON_LEFT_OUT');
        api.answers.push({ status: 200, body: { id: 'd-1' } });
        await press('erp-declaration-approve-submit');
        expect(api.sent).toEqual([{ url: `/api/t/acme${PATH}/approve`, method: 'POST', body: { expectedVersion: 3, contentHash: 'c'.repeat(64), acceptedWarnings: ['PERSON_LEFT_OUT'] } }]);
    });

    it('tells the one who prepared it that somebody else approves', () => {
        api.stored.set(PATH, declarationOf({ status: 'PENDING_APPROVAL', approveBlockedBecause: 'SAME_PERSON' }));
        show();
        expect(byId('erp-declaration-same-person')).toHaveTextContent('Somebody else must approve what you prepared');
        expect(byId('erp-declaration-open-approve')).toBeNull();
    });

    it.each(['ERP_STALE_VERSION', 'ERP_DECLARATION_CHANGED'])('reads it again on %s and waits for the person', async (reason) => {
        api.stored.set(PATH, declarationOf({ can: { ...NO_STEP, submit: true } }));
        show();
        await press('erp-declaration-open-submit');
        api.stored.set(PATH, declarationOf({ version: 4, can: { ...NO_STEP, submit: true } }));
        api.answers.push({ status: 409, reason }, { status: 200, body: { id: 'd-1' } });
        await press('erp-declaration-submit-submit');
        expect(byId('erp-declaration-submit-stale')).not.toBeNull();
        expect(api.reread).toContain(PATH);
        expect(api.sent).toHaveLength(1);
        await press('erp-declaration-submit-submit');
        expect(api.sent.map((s) => s.body.expectedVersion)).toEqual([3, 4]);
    });

    it('shows payments only to somebody who may read them, and records only on form 1', () => {
        api.stored.set(PATH, declarationOf({ declarationKind: 'TAX', records: [], recordCount: 0 }));
        show('payments', { treasury: false });
        expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Overview', 'Columns', 'Filing']);
    });

    it('never says which record of a file refused as a whole was wrong', () => {
        const d = declarationOf({ status: 'APPROVED', outcome: 'REJECTED' });
        api.stored.set(PATH, { ...d, records: d.records.map((r) => ({ ...r, result: 'REJECTED' as const })) });
        show('records');
        expect(screen.getAllByText('The authority did not say which record').length).toBe(2);
    });
});

describe('its filing', () => {
    const filing = (over = {}) => {
        api.stored.set(PATH, declarationOf({ status: 'APPROVED', can: { ...NO_STEP, record: true }, ...over }));
        show('filing');
    };

    it('says that handing off is switched off instead of offering it', () => {
        filing({ dispatchActive: false, attempts: bothForms({}) });
        expect(byId('erp-declaration-filing-off')).toHaveTextContent('Handing filings off is switched off');
        expect(byId('erp-declaration-filing-handoff')).toBeNull();
    });

    it.each<[AttemptStatus, string, string]>([
        ['READY', 'Ready to hand off', 'Nothing is handed off yet.'],
        ['DISPATCHING', 'Handed off', 'Handed off is not received.'],
        ['UNKNOWN', 'Unknown result', 'Look in the portal'],
        ['RECEIVED', 'Incoming number recorded', 'The number is not an acceptance.'],
        ['ACCEPTED', 'Accepted', 'That does not say anything was paid.'],
        ['REJECTED', 'Rejected', 'Mend it and prepare the month again.'],
        ['NOT_SENT', 'Not sent', 'Nothing reached the NRA.'],
    ])('reads %s as no more than is known', (status, name, means) => {
        filing({ attempts: [attemptOf({ status })] });
        expect(screen.getByTestId('attempt-NAP_D1-1')).toHaveTextContent(name);
        expect(screen.getByTestId('attempt-NAP_D1-1')).toHaveTextContent(means);
        expect(screen.getByTestId('attempt-NAP_D1-1')).toHaveTextContent('Boyan Kolev');
    });

    it('writes the file of each form for its preparer only, and says it was never tried', async () => {
        filing({ can: { ...NO_STEP, writeFiles: true } });
        expect(byId('erp-official-unproven')).not.toBeNull();
        expect(byId('erp-official-write-D1')).not.toBeNull();
        api.answers.push({ status: 409, body: { error: { code: 'CONFLICT', message: 'No form.' } } });
        await press('erp-official-write-D6');
        expect(api.sent[0]).toMatchObject({ url: '/api/t/acme/erp/hr/declarations/d-1/file', body: { form: 'D6' } });
        expect(byId('erp-official-refused')).toHaveTextContent('No form.');
    });

    it('keeps the written files for everybody else, with no button to write one', () => {
        filing({ outcome: 'ACCEPTED', files: [{ id: 'f-1', name: 'EMPL2021.TXT', layoutAccepted: false, producedAt: '2026-08-12T10:00:00.000Z', producedByName: null, sha256: NOTICE }] });
        expect(byId('erp-official-kept')).toHaveTextContent('EMPL2021.TXT');
        expect(byId('erp-official-write-D1')).toBeNull();
        expect(byId('erp-official-unproven')).toBeNull();
    });

    it('hands both forms off in one act', async () => {
        filing({ attempts: bothForms({}), can: { ...NO_STEP, handOff: true, record: true } });
        await press('erp-declaration-filing-handoff');
        type('erp-filing-handoff-NAP_D1', 'not a checksum');
        await press('erp-filing-handoff-submit');
        expect(api.sent).toEqual([]);
        type('erp-filing-handoff-NAP_D1', NOTICE);
        api.answers.push({ status: 200, body: { attempts: [] } });
        await press('erp-filing-handoff-submit');
        expect(api.sent[0]).toMatchObject({
            url: '/api/t/acme/erp/hr/filing-attempts/handoff',
            body: { attempts: [{ attemptId: 'at-1', expectedVersion: 1, signedSha256: NOTICE }, { attemptId: 'at-6', expectedVersion: 1 }], commandId: expect.any(String) },
        });
    });

    it('offers steps only on the newest filing of a form', () => {
        filing({ attempts: [attemptOf({ id: 'at-0', status: 'DISPATCHING' }), attemptOf({ attemptNo: 2, status: 'RECEIVED' })] });
        expect(byId('erp-attempt-NAP_D1-2-decision')).not.toBeNull();
        expect(byId('erp-attempt-NAP_D1-1-receipt')).toBeNull();
    });

    it('takes an answer for each record when form 1 was accepted in part', async () => {
        filing({ attempts: [attemptOf({ status: 'RECEIVED', incomingNumber: '2200-77', version: 5 })] });
        await press('erp-attempt-NAP_D1-1-decision');
        pick('erp-filing-decision-outcome', 'PARTLY_ACCEPTED');
        pick('erp-filing-decision-at-day', '2026-08-13');
        type('erp-filing-decision-at-time', '10:30');
        pick('erp-filing-decision-source', 'PORTAL');
        type('erp-filing-decision-notice', NOTICE);
        await press('erp-filing-decision-submit');
        expect(byId('erp-filing-decision-error')).toHaveTextContent('at least one record accepted and one rejected');
        await press('erp-filing-refused-r-2');
        await press('erp-filing-decision-submit');
        expect(byId('erp-filing-decision-error')).toHaveTextContent('Write the codes for each rejected record.');
        type('erp-filing-codes-r-2', '1207, 1311');
        expect(byId('erp-filing-decision-count')).toHaveTextContent('Accepted: 1. Rejected: 1.');
        api.answers.push('lost', { status: 200, body: {} });
        await press('erp-filing-decision-submit');
        await press('erp-filing-decision-submit');
        expect(api.sent[0]).toMatchObject({
            url: '/api/t/acme/erp/hr/filing-attempts/at-1/steps',
            body: {
                step: 'DECISION', expectedVersion: 5, outcome: 'PARTLY_ACCEPTED', acquisition: 'PORTAL', noticeSha256: NOTICE,
                records: [{ recordId: 'r-1', outcome: 'ACCEPTED' }, { recordId: 'r-2', outcome: 'REJECTED', codes: ['1207', '1311'] }],
            },
        });
        expect(api.sent[1].body).toEqual(api.sent[0].body);
    });

    it('records an incoming number as a number, not as an acceptance', async () => {
        filing({ attempts: [attemptOf({ status: 'DISPATCHING', dispatchedAt: '2026-08-12T10:00:00.000Z', version: 2 })] });
        await press('erp-attempt-NAP_D1-1-receipt');
        type('erp-filing-receipt-number', ' 2200-77 ');
        pick('erp-filing-receipt-at-day', '2026-08-12');
        type('erp-filing-receipt-at-time', '14:00');
        pick('erp-filing-receipt-source', 'PORTAL');
        api.answers.push({ status: 200, body: {} });
        await press('erp-filing-receipt-submit');
        expect(api.sent[0].body).toMatchObject({ step: 'RECEIPT', expectedVersion: 2, incomingNumber: '2200-77', acquisition: 'PORTAL' });
        expect(byId('erp-declaration-filing-done')).not.toHaveTextContent(/accepted/i);
    });
});

it.each(['overview', 'records', 'columns', 'filing'] as const)('reads in Bulgarian: %s', (tab) => {
    language.now = 'bg';
    bindDateLocale('bg');
    api.stored.set(PATH, declarationOf({
        status: 'APPROVED', attempts: bothForms({ status: 'UNKNOWN' }), can: { ...NO_STEP, record: true, discard: true },
        findings: [{ code: 'OVERDUE', severity: 'WARNING', liability: null, person: null }],
    }));
    show(tab);
    if (tab === 'filing') expect(screen.getByTestId('attempt-NAP_D1-1')).toHaveTextContent('Неизвестен резултат');
    expect(screen.getAllByRole('tab')).toHaveLength(5);
});
