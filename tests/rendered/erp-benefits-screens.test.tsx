/** @jest-environment jsdom */
/**
 * Sickness and benefit documents, their certificates for the social security
 * institute and the mandates (Inflect Business P24.2): what is offered and
 * what is not, how each state reads, and what is sent.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { bindDateLocale } from '@inflect/ui/lib/format-date';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';
import { language, pushed } from '../helpers/erp-payroll-screens';
import {
    attemptOf, certificateSummary, certificateView, documentDetail, documentRow, EVIDENCE, HASH, mandateView, NOTHING, PERSON,
} from '../helpers/erp-benefits-screens';

import type { BenefitChangeView } from '@/lib/erp/benefits/wire';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-payroll-screens').payrollIntlDouble);
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-payroll-screens').recordedNavigationDouble);
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
jest.mock('@/lib/hooks/use-tenant-swr', () => jest.requireActual('../helpers/erp-payroll-screens').swrOrErrorDouble);
jest.mock('@/components/ui/combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').comboboxDouble);
jest.mock('@/components/ui/async-combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').asyncComboboxDouble);
jest.mock('@/components/ui/date-picker/date-picker', () => jest.requireActual('../helpers/erp-hr-time-doubles').datePickerDouble);
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { BenefitsClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/benefits/BenefitsClient';
import { DocumentClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/benefits/[documentId]/DocumentClient';
import { PaperLogClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/benefits/log/PaperLogClient';
import { MandatesClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/benefits/mandates/MandatesClient';

const LIST = '/erp/hr/benefits/documents';
const DOC = `${LIST}/d-1`;
const CERT = '/erp/hr/benefits/certificates/c-1';
const MANDATES = '/erp/hr/benefits/mandates?bookId=b-1';
const TODAY = '2026-07-31';
const byId = (id: string) => document.getElementById(id);
const press = async (id: string) => {
    fireEvent.click(byId(id)!);
    await settle();
};
const type = (id: string, value: string) => fireEvent.change(screen.queryByTestId(id) ?? byId(id)!, { target: { value } });
const showList = () => render(<BenefitsClient employers={[{ id: 'b-1', code: 'BG01', name: 'Synthetic Books' }]} canRecord initialFilters={{}} today={TODAY} />);
const showDoc = (over = {}) => render(<DocumentClient documentId="d-1" viewer={{ userId: 'u-hr', manage: true, bank: false, ...over }} today={TODAY} />);
const showMandates = () => render(<MandatesClient employers={[{ id: 'b-1', code: 'BG01', name: 'Synthetic Books' }]} initialBookId="b-1" viewerId="u-hr" today={TODAY} />);

/** A document with one approved certificate and its filings. */
function filed(attempts: ReturnType<typeof attemptOf>[], { dispatchActive = true, signer = true } = {}) {
    const summary = certificateSummary({ status: 'APPROVED' });
    api.stored.set(DOC, documentDetail({ state: 'TO_FILE', certificates: [summary], next: { code: null, why: 'NOT_ANSWERED' } }));
    api.stored.set(CERT, certificateView({ ...summary, can: { submit: false, approve: false, discard: false, readContent: signer } }));
    api.stored.set(MANDATES, { rows: [mandateView(signer ? { signerUserId: 'u-hr' } : {})] });
    api.stored.set(`${CERT}/attempts`, { attempts, dispatchActive });
}

beforeEach(() => {
    language.now = 'en';
    bindDateLocale('en');
    pushed.length = 0;
    resetApi('/t/acme/erp/hr/benefits');
});

describe('the list of documents', () => {
    it('says how each stands, when it is due and what comes next', () => {
        api.stored.set(LIST, {
            rows: [
                documentRow({ fileBy: '2026-07-24', dueOn: '2026-07-25', overdue: true, needsAbsence: true }),
                documentRow({ id: 'd-2', state: 'AWAITING_ANSWER', certificate: certificateSummary({ status: 'APPROVED' }) }),
                documentRow({ id: 'd-3', state: 'ACCEPTED', documentKind: 'BENEFIT_APPLICATION' }),
            ],
            nextCursor: null,
        });
        showList();
        const rows = within(screen.getByTestId('erp-benefits-table')).getAllByRole('row').slice(1);
        expect(rows[0]).toHaveTextContent('Certificate to prepare');
        expect(rows[0]).toHaveTextContent('Link the absence');
        expect(rows[0]).toHaveTextContent('Late');
        // The working day before the legal one is what to go by, and the legal one is named.
        expect(rows[0]).toHaveTextContent('24 Jul 2026');
        expect(rows[0]).toHaveTextContent('25 Jul 2026');
        expect(rows[1]).toHaveTextContent('Waiting for an answer');
        expect(rows[1]).toHaveTextContent('Record what NSSI answered');
        expect(rows[2]).toHaveTextContent('Benefit application');
        expect(rows[2]).toHaveTextContent('Accepted by NSSI');
        expect(rows[2]).not.toHaveTextContent('Late');
    });

    it('reads in Bulgarian', () => {
        language.now = 'bg';
        bindDateLocale('bg');
        api.stored.set(LIST, { rows: [documentRow()], nextCursor: null });
        showList();
        expect(byId('erp-benefits-record')).toHaveTextContent(/^Документ$/);
        // Names and employment numbers are the person's own.
        expect(document.body.textContent!.replace(/Mila Georgieva|HR-0001/g, '')).not.toMatch(/[A-Za-z]{3,}/);
    });

    it('offers no recording to a person who may only read', () => {
        api.stored.set(LIST, { rows: [], nextCursor: null });
        render(<BenefitsClient employers={[]} canRecord={false} initialFilters={{}} today={TODAY} />);
        expect(byId('erp-benefits-record')).toBeNull();
    });
});

describe('recording a document', () => {
    async function open() {
        api.stored.set(LIST, { rows: [], nextCursor: null });
        showList();
        await press('erp-benefits-record');
        fireEvent.click(screen.getByTestId('benefit-doc-person'));
    }
    const fill = () => {
        type('benefit-doc-reason', 'QUARANTINE');
        type('benefit-doc-number', 'E20261234567');
        type('benefit-doc-issued', '2026-07-13');
        type('benefit-doc-from', '2026-07-13');
        type('benefit-doc-to', '2026-07-17');
        type('benefit-doc-log', '12');
        fireEvent.click(byId('benefit-doc-continuation-FIRST')!);
    };

    it('says before sending what the certificate cannot be prepared for', async () => {
        await open();
        fill();
        type('benefit-doc-reason', 'MATERNITY');
        expect(byId('benefit-doc-reason-refused')).toHaveTextContent('Prepare it outside Inflect.');
        await press('benefit-doc-submit');
        expect(byId('benefit-doc-error')).toHaveTextContent('Inflect does not prepare a certificate for this reason yet.');
        fireEvent.click(byId('benefit-doc-kind-BENEFIT_APPLICATION')!);
        type('benefit-doc-form', 'OTHER');
        expect(byId('benefit-doc-form-refused')).toHaveTextContent('only for the applications in this list');
        expect(api.sent).toEqual([]);
    });

    it('sends the same command again when no answer came, then opens the document', async () => {
        await open();
        fill();
        api.answers.push('lost');
        await press('benefit-doc-submit');
        expect(byId('benefit-doc-no-answer')).not.toBeNull();
        api.answers.push({ status: 201, body: { id: 'd-9' } });
        await press('benefit-doc-submit');
        expect(api.sent).toHaveLength(2);
        expect(api.sent[1].body).toEqual(api.sent[0].body);
        expect(api.sent[0]).toMatchObject({
            url: `/api/t/acme${LIST}`,
            method: 'POST',
            body: { employmentId: 'e-1', presentedOn: TODAY, details: { form: 'SICK_NOTE', number: 'E20261234567', reason: 'QUARANTINE', leaveFrom: '2026-07-13', leaveTo: '2026-07-17' }, commandId: expect.any(String) },
        });
        expect(pushed).toEqual(['/t/acme/erp/hr/benefits/d-9']);
    });
});

describe('recording an application', () => {
    async function open() {
        api.stored.set(LIST, { rows: [], nextCursor: null });
        showList();
        await press('erp-benefits-record');
        fireEvent.click(screen.getByTestId('benefit-doc-person'));
        fireEvent.click(byId('benefit-doc-kind-BENEFIT_APPLICATION')!);
    }

    it('asks only what the application calls for, and sends the child as its birth certificate names it', async () => {
        await open();
        type('benefit-doc-form', 'ANNEX_2');
        type('benefit-doc-capacity', '1');
        type('benefit-doc-leave-reason', '1');
        // The day the child left the hospital belongs to another application.
        expect(screen.queryByTestId('benefit-doc-discharged') ?? byId('benefit-doc-discharged')).toBeNull();
        type('benefit-doc-from', '2026-07-20');
        type('benefit-doc-to', '2026-12-01');
        type('benefit-doc-order', 'ЗАП-3');
        type('benefit-doc-order-day', '2026-07-17');
        type('benefit-doc-log', '18');
        type('benefit-doc-child-0-name', 'Дете Синтетично Измислено');
        type('benefit-doc-child-0-born', '2026-07-19');
        await press('benefit-doc-submit');
        // No identifier yet, so the paper that stands for it is asked.
        expect(byId('benefit-doc-error')).not.toBeNull();
        expect(api.sent).toEqual([]);
        type('benefit-doc-child-0-paper', '1234');
        type('benefit-doc-child-0-paper-day', '2026-07-20');
        type('benefit-doc-child-0-mother', 'Майка Синтетична Измислена');
        api.answers.push({ status: 201, body: { id: 'd-9' } });
        await press('benefit-doc-submit');
        expect(api.sent[0].body.details).toMatchObject({
            form: 'ANNEX_2', capacity: 1, leaveReason: 1, leaveOrder: { number: 'ЗАП-3', signedOn: '2026-07-17' }, dischargedOn: null, adoption: null,
            children: [{ identifier: null, birthCertificate: { number: '1234', issuedOn: '2026-07-20' }, mother: { fullName: 'Майка Синтетична Измислена', identifier: null }, father: null }],
        });
    });
});

describe('a change after the certificate', () => {
    const change = (over: Partial<BenefitChangeView> = {}): BenefitChangeView => ({
        id: 'x-1', receivedOn: '2026-07-29', dueOn: '2026-08-03', details: { kinds: ['EMPLOYMENT_ENDED'], since: '2026-07-16', diedOn: null, paidLeave: null, otherText: null, logNumber: null },
        state: 'TO_PREPARE', overdue: false, certificate: null, version: 1, can: { prepare: true, withdraw: true }, ...over,
    });

    it('is offered when the records show one nobody told НОИ of', async () => {
        api.stored.set(DOC, documentDetail({ state: 'ACCEPTED', next: { code: null, why: 'NOTHING_CHANGED' }, toReport: ['EMPLOYMENT_ENDED'], endedFrom: '2026-07-16', can: { ...NOTHING, recordChange: true } }));
        showDoc();
        expect(byId('erp-benefit-to-report')).toHaveTextContent('The employment ended');
        await press('erp-benefit-record-change');
        // Both are known already: what happened, and from which day.
        api.answers.push({ status: 201, body: { id: 'x-1' } });
        await press('benefit-change-submit');
        expect(api.sent).toEqual([{
            url: `/api/t/acme${DOC}/changes`, method: 'POST',
            body: { receivedOn: TODAY, details: { kinds: ['EMPLOYMENT_ENDED'], since: '2026-07-16', diedOn: null, paidLeave: null, otherText: null, logNumber: null }, commandId: expect.any(String) },
        }]);
    });

    it('goes on a certificate of its own, or is withdrawn', async () => {
        api.stored.set(DOC, documentDetail({ state: 'ACCEPTED', next: { code: null, why: 'NOTHING_CHANGED' }, changes: [change({ overdue: true }), change({ id: 'x-2', state: 'WITHDRAWN', can: { prepare: false, withdraw: false } })] }));
        showDoc();
        const [waits, gone] = [...document.querySelectorAll<HTMLElement>('[data-change]')];
        expect(waits).toHaveTextContent('3 Aug 2026');
        expect(waits).toHaveTextContent('Late');
        expect(within(gone).queryAllByRole('button')).toEqual([]);
        fireEvent.click(within(waits).getAllByRole('button')[0]);
        await settle();
        api.answers.push({ status: 201, body: { id: 'c-2' } });
        await press('benefit-change-prepare-submit');
        expect(api.sent[0]).toMatchObject({ url: `/api/t/acme${DOC}/changes/x-1/certificates`, body: { expectedVersion: 1, commandId: expect.any(String) } });
    });
});

describe("the institute's file", () => {
    const fileState = (over = {}) => ({ files: [], missing: [], problems: [], preparedBefore: false, ...over });

    it('is written by the signer, and says first what it still needs', () => {
        filed([]);
        api.stored.set(`${CERT}/file`, fileState({ missing: ['noiOffice'], problems: [{ field: 'personNames', code: 'LETTERS_NOT_ALLOWED' }] }));
        const { unmount } = showDoc();
        expect(within(byId('erp-benefit-file-needs-1')!).getAllByRole('listitem')).toHaveLength(2);
        expect(byId('erp-official-write-noi-1')).toBeNull();
        unmount();
        api.stored.set(`${CERT}/file`, fileState());
        showDoc();
        expect(byId('erp-official-write-noi-1')).not.toBeNull();
    });

    it('is nobody else\'s to ask for', () => {
        filed([], { signer: false });
        showDoc();
        expect(api.read).not.toContain(`${CERT}/file`);
    });

    it('is not written again once the institute answered', () => {
        const summary = certificateSummary({ status: 'APPROVED', result: 'ACCEPTED' });
        api.stored.set(DOC, documentDetail({ state: 'ACCEPTED', certificates: [summary], next: { code: null, why: 'NOTHING_CHANGED' } }));
        api.stored.set(CERT, certificateView({ ...summary, can: { submit: false, approve: false, discard: false, readContent: true } }));
        api.stored.set(MANDATES, { rows: [] });
        api.stored.set(`${CERT}/file`, fileState({ missing: ['noiOffice'], files: [{ id: 'f-1', layout: 'NOI_ANNEX_9', name: 'Pril9_20072026_1.xml', sha256: HASH, byteLength: 9, producedAt: '2026-07-20T09:00:00.000Z', producedByName: 'Ivan Petrov', layoutAccepted: false }] }));
        showDoc();
        expect(byId('erp-benefit-file-1-kept')).toHaveTextContent('Pril9_20072026_1.xml');
        expect(byId('erp-official-write-noi-1')).toBeNull();
        expect(byId('erp-benefit-file-needs-1')).toBeNull();
    });
});

describe('the log of papers', () => {
    it('lists what came in, by whom and when, with a file of it', () => {
        api.stored.set('/erp/hr/benefits/log?bookId=b-1&year=2026', {
            rows: [
                { kind: 'SICK_NOTE', documentId: 'd-1', logNumber: '12', receivedOn: '2026-07-20', person: PERSON, dueOn: '2026-08-10', state: 'ACCEPTED', acceptedReference: 'NOI-77', keepUntil: '2031-12-31' },
                { kind: 'CHANGE_DECLARATION', documentId: 'd-1', logNumber: '14', receivedOn: '2026-07-29', person: PERSON, dueOn: '2026-08-03', state: 'WITHDRAWN', acceptedReference: null, keepUntil: '2031-12-31' },
            ],
            truncated: false,
        });
        render(<PaperLogClient employers={[{ id: 'b-1', code: 'BG01', name: 'Synthetic Books' }]} initialBookId="b-1" initialYear={2026} thisYear={2026} />);
        const rows = within(screen.getByTestId('erp-benefit-log-table')).getAllByRole('row').slice(1);
        expect(rows[0]).toHaveTextContent(/12.*Mila Georgieva.*Accepted by NSSI.*NOI-77/);
        expect(rows[1]).toHaveTextContent('Withdrawn');
        expect(byId('erp-benefit-log-file')).toHaveAttribute('href', '/api/t/acme/erp/hr/benefits/log/export?bookId=b-1&year=2026');
    });
});

describe('one document', () => {
    it('offers only what the server says can be done', () => {
        api.stored.set(DOC, documentDetail({ can: { ...NOTHING, change: true, prepare: true } }));
        showDoc();
        const offered = (act: string) => byId(`erp-benefit-open-${act}`) !== null;
        expect(['change', 'prepare', 'hold', 'release', 'withdraw', 'restate'].map(offered)).toEqual([true, true, false, false, false, false]);
    });

    it('names what is missing and where to put it right', () => {
        api.stored.set(DOC, documentDetail({ problems: ['ACCOUNT_NOT_DECLARED', 'NO_CONTRACT_THAT_DAY'], can: { ...NOTHING, change: true } }));
        showDoc();
        const missing = byId('erp-benefit-missing')!;
        expect(missing).toHaveTextContent('The person has not declared an account for the benefit.');
        expect(missing).toHaveTextContent('No contract is in force on the first day.');
        expect(within(missing).getByRole('button', { name: 'Benefit details' })).toBeInTheDocument();
        expect(within(missing).getByRole('link', { name: 'Open contracts' })).toHaveAttribute('href', expect.stringMatching(/^\/t\/acme\/erp\/hr\//));
    });

    it('reads the document again when it changed meanwhile, and sends nothing by itself', async () => {
        api.stored.set(DOC, documentDetail({ can: { ...NOTHING, prepare: true } }));
        showDoc();
        await press('erp-benefit-open-prepare');
        api.answers.push({ status: 409, reason: 'ERP_STALE_VERSION' });
        api.stored.set(DOC, documentDetail({ version: 4, can: { ...NOTHING, prepare: true } }));
        await press('benefit-prepare-submit');
        expect(byId('benefit-prepare-stale')).not.toBeNull();
        expect(api.reread).toContain(DOC);
        expect(api.sent).toHaveLength(1);
        api.answers.push({ status: 201, body: { id: 'c-1' } });
        await press('benefit-prepare-submit');
        expect(api.sent.map((s) => s.body.expectedVersion)).toEqual([3, 4]);
    });

    it('explains a deletion that has to come before a new certificate', () => {
        api.stored.set(DOC, documentDetail({ state: 'TO_DELETE', next: { code: 'DELETE', why: 'KEY_FIELD_CHANGED' }, can: { ...NOTHING, prepare: true } }));
        showDoc();
        expect(byId('erp-benefit-next')).toHaveTextContent('A deletion is needed');
        expect(byId('erp-benefit-next')).toHaveTextContent('The old certificate is deleted first, then a new one is filed.');
    });
});

describe('a certificate', () => {
    const pending = (can: Partial<ReturnType<typeof certificateView>['can']>) => {
        const summary = certificateSummary({ status: 'PENDING_APPROVAL' });
        api.stored.set(DOC, documentDetail({ state: 'IN_PREPARATION', certificates: [summary] }));
        api.stored.set(CERT, certificateView({ ...summary, warnings: ['PAST_DUE', 'NO_WORKING_DAYS'], can: { submit: false, approve: false, discard: false, readContent: false, ...can } }));
        api.stored.set(MANDATES, { rows: [mandateView()] });
    };

    it('is approved only after each warning is accepted, by the content shown', async () => {
        pending({ approve: true });
        showDoc();
        await press('erp-benefit-certificate-approve');
        fireEvent.click(byId('benefit-approve-PAST_DUE')!);
        await press('benefit-approve-submit');
        expect(byId('benefit-approve-error')).not.toBeNull();
        expect(api.sent).toEqual([]);
        fireEvent.click(byId('benefit-approve-NO_WORKING_DAYS')!);
        api.answers.push({ status: 200, body: { id: 'c-1' } });
        await press('benefit-approve-submit');
        expect(api.sent).toEqual([
            { url: `/api/t/acme${CERT}/approve`, method: 'POST', body: { expectedVersion: 2, contentHash: HASH, acceptedWarnings: ['PAST_DUE', 'NO_WORKING_DAYS'] } },
        ]);
    });

    it('waits for somebody else when the reader prepared it, and names who may open it', () => {
        pending({});
        showDoc();
        expect(byId('erp-benefit-certificate-approve')).toBeNull();
        expect(screen.getByText('Somebody else must approve what you prepared or sent.')).toBeInTheDocument();
        expect(byId('erp-benefit-signer-only-1')).toHaveTextContent('Only Ivan Petrov opens this certificate, by the mandate for NSSI.');
        expect(byId('erp-benefit-certificate-read')).toBeNull();
        expect(byId('erp-benefit-control-sheet')).toBeNull();
    });

    it('gives its signer the content and the control sheet', () => {
        filed([]);
        showDoc();
        expect(byId('erp-benefit-certificate-read')).not.toBeNull();
        expect(byId('erp-benefit-control-sheet')).toHaveAttribute('href', `/api/t/acme${CERT}/control-sheet`);
        expect(byId('erp-benefit-filing-prepare')).not.toBeNull();
    });
});

describe('filing at the portal', () => {
    it('says that handing off is off, and offers no hand-off', () => {
        filed([attemptOf()], { dispatchActive: false });
        showDoc();
        expect(byId('erp-benefit-filing-paused')).toHaveTextContent('The deadline still runs.');
        expect(byId('erp-benefit-filing-handoff')).toBeNull();
        expect(screen.getByText('Handing off is switched off in Inflect for now.')).toBeInTheDocument();
    });

    it('does not take an unknown result for one that was not sent', () => {
        filed([attemptOf({ status: 'UNKNOWN', dispatchedAt: new Date('2026-07-30T08:00:00.000Z') } as never)]);
        showDoc();
        expect(byId('erp-benefit-attempt-unknown-1')).toHaveTextContent('It is not known whether NSSI received this.');
        // Another filing waits until somebody looked.
        expect(byId('erp-benefit-filing-prepare')).toBeNull();
        expect(byId('erp-benefit-filing-RECEIPT')).not.toBeNull();
    });

    it('does not take an incoming number for an acceptance', () => {
        filed([attemptOf({ status: 'RECEIVED', incomingNumber: 'NOI-77' })]);
        showDoc();
        expect(screen.getByText('NSSI gave an incoming number. It has not accepted the certificate yet.')).toBeInTheDocument();
    });

    it('records a return with its codes and its proof', async () => {
        filed([attemptOf({ status: 'RECEIVED', incomingNumber: 'NOI-77' })]);
        showDoc();
        await press('erp-benefit-filing-DECISION');
        fireEvent.click(byId('benefit-filing-outcome-REJECTED')!);
        type('benefit-filing-day', '2026-07-30');
        type('benefit-filing-time', '10:15');
        await press('benefit-filing-step-submit');
        expect(byId('benefit-filing-step-error')).not.toBeNull();
        expect(api.sent).toEqual([]);
        type('benefit-filing-rejection', 'E12\nE07');
        type('benefit-filing-evidence', EVIDENCE);
        api.answers.push({ status: 200, body: { id: 't-1' } });
        await press('benefit-filing-step-submit');
        expect(api.sent[0]).toMatchObject({
            url: '/api/t/acme/erp/hr/filing-attempts/t-1/steps',
            body: { expectedVersion: 4, step: 'DECISION', outcome: 'REJECTED', codes: ['E12', 'E07'], noticeSha256: EVIDENCE, acquisition: 'PORTAL', commandId: expect.any(String) },
        });
    });

    it('shows a colleague that no filing is open, and no act of the signer', () => {
        filed([], { signer: false });
        showDoc();
        expect(screen.getByText('No filing is open yet. The signer named by the mandate opens it.')).toBeInTheDocument();
        expect(byId('erp-benefit-filing-prepare')).toBeNull();
    });
});

describe('mandates', () => {
    it('are put in force by another person only', async () => {
        api.stored.set(MANDATES, { rows: [mandateView({ state: 'REQUESTED', activatedByName: null })], canRequest: true });
        showMandates();
        expect(byId('erp-noi-mandate-ask')).toHaveTextContent('Mandate');
        const row = within(screen.getByTestId('erp-noi-mandates-table')).getAllByRole('row')[1];
        expect(row).toHaveTextContent('Waiting for another person');
        fireEvent.click(within(row).getByText('Ivan Petrov'));
        await settle();
        expect(byId('erp-noi-mandate-waits')).not.toBeNull();
        expect(byId('erp-noi-mandate-activate')).toBeNull();
    });

    it('are not asked for by somebody who may only read them', () => {
        api.stored.set(MANDATES, { rows: [], canRequest: false });
        showMandates();
        expect(byId('erp-noi-mandate-ask')).toBeNull();
        expect(screen.getByText('No mandate yet')).toBeInTheDocument();
    });
});
