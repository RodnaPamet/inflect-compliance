/**
 * A checklist record's page in the browser (Islestone module A33c; the page of
 * Islestone's sub-phase 4.5b, same licensor, its owner decisions 468 to 472):
 *
 *   1. A started record says how far it is and what it still misses, each with a
 *      link to its check; "Complete" is offered only when nothing is missing and
 *      the server lets the viewer complete it.
 *   2. The named signer signs a ready section with one POST; nobody else is
 *      offered it.
 *   3. A completed record offers no change, and shows its content hash and its PDF.
 *   4. A result met by a newer one (409) is shown beside it, never overwritten.
 *   5. The same page in Bulgarian.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/checklists/records/rec-1',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ada' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

import { ChecklistRecordView } from '@/components/pm/checklists/record/ChecklistRecordView';
import { TooltipProvider } from '@inflect/ui/components/ui/tooltip';
import type { ChecklistRecordData } from '@/lib/pm/checklists/record-types';

const PATH = '/api/t/acme/pm/checklist-records/rec-1';
const RECORD: ChecklistRecordData = {
    id: 'rec-1',
    projectId: 'p-1',
    checklistId: 'cl-1',
    checklistName: 'Handover',
    versionNumber: 2,
    name: 'Flat 4',
    status: 'STARTED',
    workItemId: null,
    startedByUserId: 'u-ada',
    startedAt: '2027-01-13T10:00:00.000Z',
    completedAt: null,
    cancelledAt: null,
    counts: { checks: 2, recorded: 1, passed: 1, failed: 0, notApplicable: 0 },
    project: { id: 'p-1', name: 'Depot', keyPrefix: 'DEP', archived: false },
    recipientListId: null,
    workItem: null,
    completedByUserId: null,
    cancelledByUserId: null,
    cancelReason: null,
    contentHash: null,
    supersedesChecklistRecordId: null,
    version: 1,
    newerVersionNumber: null,
    sections: [
        {
            id: 'sec-1',
            sectionKey: 's1',
            title: 'Keys',
            signOffRequired: true,
            state: 'open',
            waitsFor: null,
            signOff: { id: 'so-1', signerUserId: 'u-ada', signedByUserId: null, signedAt: null, resultsHash: null, ready: true, carried: false },
            checks: [
                {
                    id: 'chk-1',
                    checkKey: 'k1',
                    title: 'Keys returned',
                    guidance: null,
                    evidenceRequired: false,
                    failNeedsWorkItem: false,
                    notApplicableAllowed: true,
                    workItemTypeId: null,
                    result: { id: 'res-1', value: 'PASSED', remark: null, workItem: null, workItemOpenedHere: false, recordedByUserId: 'u-bo', recordedAt: '2027-01-13T10:05:00.000Z', version: 1, evidence: { available: 0, checking: 0, held: 0 }, gaps: [] },
                },
            ],
        },
        {
            id: 'sec-2',
            sectionKey: 's2',
            title: 'Alarm',
            signOffRequired: false,
            state: 'waiting',
            waitsFor: { sectionId: 'sec-1', title: 'Keys', signerUserId: 'u-ada' },
            signOff: null,
            checks: [{ id: 'chk-2', checkKey: 'k2', title: 'Alarm set', guidance: null, evidenceRequired: false, failNeedsWorkItem: false, notApplicableAllowed: true, workItemTypeId: null, result: null }],
        },
    ],
    removed: [],
    missing: [
        { reason: 'CHECKS_WITHOUT_RESULT', count: 1, ids: ['chk-2'] },
        { reason: 'SIGN_OFF_MISSING', count: 1, ids: ['sec-1'] },
    ],
    people: { 'u-ada': 'Ada', 'u-bo': 'Bo' },
    viewer: { record: true, openWorkItem: true, edit: true, manage: false, complete: true, signs: ['sec-1'] },
};
const signed: ChecklistRecordData = {
    ...RECORD,
    sections: [
        { ...RECORD.sections[0]!, state: 'signed', signOff: { ...RECORD.sections[0]!.signOff!, signedByUserId: 'u-ada', signedAt: '2027-01-13T11:00:00.000Z', resultsHash: 'b'.repeat(64) } },
        { ...RECORD.sections[1]!, state: 'open', waitsFor: null },
    ],
    missing: [RECORD.missing[0]!],
    viewer: { ...RECORD.viewer, signs: [] },
};
const HASH = 'c'.repeat(64);
const completed: ChecklistRecordData = {
    ...signed,
    status: 'COMPLETED',
    completedAt: '2027-01-13T12:00:00.000Z',
    completedByUserId: 'u-bo',
    contentHash: HASH,
    missing: [],
    viewer: { record: false, openWorkItem: false, edit: false, manage: false, complete: false, signs: [] },
};

let calls: Array<{ method: string; url: string; body: unknown; ifMatch: string | null }> = [];
/** `fetch`: each "METHOD url" answers its [status, body]; the record itself reads as `now`. */
function answers(now: () => ChecklistRecordData, table: Record<string, [number, unknown]> = {}) {
    calls = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined, ifMatch: new Headers(init?.headers).get('If-Match') });
        const [status, body] = table[`${method} ${url}`] ?? (url === PATH && method === 'GET' ? [200, now()] : [404, { error: { code: 'NOT_FOUND', message: 'none' } }]);
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url, headers: new Headers({ 'content-type': 'application/json' }), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
}
const page = (record: ChecklistRecordData) =>
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <TooltipProvider>
                <ChecklistRecordView initial={record} hasWorkConfig={false} />
            </TooltipProvider>
        </SWRConfig>,
    );

beforeEach(() => {
    mockLocale = 'en';
    mockToast.success.mockReset();
    mockToast.error.mockReset();
});

describe("a checklist record's page", () => {
    it('says how far it is and what it misses, and keeps a section closed until the one before it is signed', async () => {
        answers(() => RECORD);
        const { container } = page(RECORD);
        expect(screen.getByRole('heading', { level: 1, name: 'Handover: Flat 4' })).toBeInTheDocument();
        expect(screen.getByText('1 of 2 checks recorded')).toBeInTheDocument();
        expect(screen.getByRole('progressbar', { name: 'Checks recorded' })).toHaveAttribute('aria-valuenow', '50');
        expect(screen.getByText('Opens once Ada signs off Keys.')).toBeInTheDocument();
        const missing = within(screen.getByTestId('missing-list'));
        expect(missing.getByText('1 check has no result')).toHaveAttribute('href', '#check-chk-2');
        expect(missing.getByText('1 section is not signed off')).toHaveAttribute('href', '#section-sec-1');
        expect(screen.queryByRole('button', { name: 'Complete' })).toBeNull();
        const waiting = within(screen.getByRole('radiogroup', { name: 'Result of Alarm set' })).getAllByRole('radio') as HTMLButtonElement[];
        expect(waiting.filter((r) => !r.disabled)).toEqual([]);
        await waitFor(() => expect(calls.length).toBeGreaterThan(0));
        expect(await axe(container)).toHaveNoViolations();
    });

    it('lets the named signer sign a ready section, with one POST', async () => {
        let now = RECORD;
        answers(() => now, { [`POST ${PATH}/sign-offs/sec-1/sign`]: [200, signed] });
        page(RECORD);
        now = signed;
        await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Sign off section 1' })));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Keys signed off.'));
        expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
        expect(await screen.findByText(/^Signed off by Ada on /)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Sign off section 1' })).toBeNull();
    });

    it('offers the sign-off to nobody but the named signer', async () => {
        const other = { ...RECORD, viewer: { ...RECORD.viewer, signs: [] } };
        answers(() => other);
        page(other);
        await waitFor(() => expect(calls.length).toBeGreaterThan(0));
        expect(screen.getByText('Ready for Ada to sign off.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Sign off section 1' })).toBeNull();
    });

    it('shows a newer result beside the choice it met, and overwrites nothing', async () => {
        answers(() => RECORD, { [`PUT ${PATH}/results/chk-1`]: [409, { error: { code: 'CONFLICT', message: 'This was changed by someone else.', details: { reason: 'VERSION_CONFLICT' } } }] });
        page(RECORD);
        const group = screen.getByRole('radiogroup', { name: 'Result of Keys returned' });
        await act(async () => void fireEvent.click(within(group).getByRole('radio', { name: 'Failed' })));
        expect(await screen.findByText('Bo recorded Passed while you chose Failed.')).toBeInTheDocument();
        const puts = calls.filter((c) => c.method === 'PUT');
        expect(puts.map((p) => [p.body, p.ifMatch])).toEqual([[{ value: 'FAILED', remark: null }, '"1"']]);
    });

    it('offers no change once completed, and shows the content hash', async () => {
        answers(() => completed);
        page(completed);
        await waitFor(() => expect(calls.length).toBeGreaterThan(0));
        expect(screen.getByTestId('record-hash')).toHaveTextContent(HASH);
        expect(screen.getByRole('link', { name: 'Download the PDF' })).toHaveAttribute('href', `${PATH}/pdf`);
        expect((screen.getAllByRole('radio') as HTMLButtonElement[]).filter((r) => !r.disabled)).toEqual([]);
        expect(screen.queryByTestId('record-footer')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Cancel checklist record' })).toBeNull();
    });

    it('is worded in Bulgarian', async () => {
        mockLocale = 'bg';
        answers(() => RECORD);
        page(RECORD);
        await waitFor(() => expect(calls.length).toBeGreaterThan(0));
        expect(within(screen.getByTestId('missing-list')).getByText('1 проверка е без резултат')).toBeInTheDocument();
        expect(within(screen.getByRole('radiogroup', { name: 'Резултат от Keys returned' })).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Успешна', 'Неуспешна', 'Неприложима']);
    });
});
