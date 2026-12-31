/**
 * Infleqt Audit 3H (#6241; owner decisions 77, 78 and 188) — what a client user
 * is told about an upload, and what both sides see of a file found infected.
 *
 *   - the kinds of file accepted are stated under the file field, read from the
 *     server's view, and that a file may be of any size (2026-12-26);
 *   - a file too large for one request goes in pieces, and is listed once saved;
 *   - a refusal the server sends (wrong type, flagged as unsafe) is
 *     said in place, in plain words, not as a passing toast or a code;
 *   - a flagged file is named and labelled, never linked to a download that
 *     would refuse; every other one links, and nothing is said of a check.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/client',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));
let mockLocale = 'en';
jest.mock('next-intl', () => ({ ...jest.requireActual('../../__mocks__/next-intl'), useLocale: () => mockLocale }));
afterEach(() => {
    mockBegin.mockClear();
    mockOffer.mockClear();
    mockLocale = 'en';
});

const mockBegin = jest.fn(async (..._args: unknown[]) => undefined);
const mockOffer = jest.fn(async () => undefined);
jest.mock('@/lib/upload/upload-queue', () => ({
    beginUpload: (...args: unknown[]) => mockBegin(...args),
    offerEveryDoor: () => mockOffer(),
}));

import { announceSaved } from '@/lib/upload/any-size';
import { ClientRequestDetail } from '@/components/client/ClientRequestDetail';
import { RequestItemList } from '@/components/evidence-requests/RequestItemList';
import type { ClientRequestDetail as Detail } from '@/components/client/client-request-types';
import { acceptedKinds, refusalBeforeSending, uploadRefusalOf } from '@/components/client/upload-limits';
import en from '../../messages/en.json';

const t = en.clientRequests;
const MB = 1024 * 1024;
const ACCEPTED = 'Any size. Large files can be paused and resumed. Accepted: PDF, CSV, images.';

function detail(): Detail {
    return {
        id: 'r-1',
        number: 1,
        label: 'R-1',
        title: 'Leaver list',
        auditId: 'a-1',
        auditTitle: 'FY2026 audit',
        status: 'OPEN',
        dueDate: null,
        overdue: false,
        askedOfMe: true,
        description: null,
        requestees: [{ id: 'me', name: 'Me', primary: true }],
        requesters: [{ id: 'aud', name: 'Ana Auditor', primary: true }],
        history: [],
        submittedAt: null,
        responseNote: null,
        returnReason: null,
        uploadLimits: { acceptedTypes: ['application/pdf', 'text/csv', 'image/png', 'image/jpeg'] },
        items: [],
        actions: { LINK: true, SUBMIT: true, COMMENT: false, REASSIGN: false, RECALL: false },
    };
}

/** Serves the request; a POST to `/files` answers `upload`. */
function serve(upload?: { status: number; body: unknown }) {
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/comments')) {
            return { ok: true, status: 200, json: async () => ({ threads: [], truncated: false, canComment: false }) } as unknown as Response;
        }
        if (url.endsWith('/files') && init?.method === 'POST' && upload) {
            return { ok: upload.status < 400, status: upload.status, json: async () => upload.body } as unknown as Response;
        }
        return { ok: true, status: 200, json: async () => detail() } as unknown as Response;
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
}

function choose(file: File) {
    const input = document.getElementById('client-request-file') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
}

function sized(name: string, type: string, bytes: number): File {
    const file = new File(['x'], name, { type });
    Object.defineProperty(file, 'size', { value: bytes });
    return file;
}

describe('the upload states its limits and its refusals', () => {
    it('says that any size is taken, and the kinds accepted, under the file field', async () => {
        serve();
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        expect(await screen.findByText(ACCEPTED)).toBeInTheDocument();
        expect((document.getElementById('client-request-file') as HTMLInputElement).accept).toBe(
            'application/pdf,text/csv,image/png,image/jpeg',
        );
    });

    it('sends a file one request can carry in one request', async () => {
        const fetchMock = serve({ status: 201, body: {} });
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        await screen.findByText(ACCEPTED);
        choose(sized('ledger.pdf', 'application/pdf', 25 * MB));
        fireEvent.submit(document.getElementById('client-request-upload')!);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/r-1\/files$/), expect.objectContaining({ method: 'POST' })));
        expect(mockBegin).not.toHaveBeenCalled();
    });

    it('sends a larger one in pieces with what was written beside it, clears the form, and lists it once it is saved', async () => {
        const fetchMock = serve();
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        await screen.findByText(ACCEPTED);
        const ledger = sized('ledger.pdf', 'application/pdf', 26 * MB);
        choose(ledger);
        fireEvent.change(document.getElementById('client-request-file-title')!, { target: { value: ' Ledger ' } });
        fireEvent.submit(document.getElementById('client-request-upload')!);
        await waitFor(() => expect((document.getElementById('client-request-file-title') as HTMLInputElement).value).toBe(''));
        expect(mockBegin).toHaveBeenCalledWith('/api/t/acme/client/uploads', ledger, {
            purpose: 'CLIENT_REQUEST_FILE', targetId: 'r-1', details: { title: 'Ledger' },
        });
        expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toBe(false);

        const reads = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/r-1')).length;
        const before = reads();
        act(() => announceSaved({ purpose: 'CLIENT_REQUEST_FILE', targetId: 'r-2', recordId: 'x', kind: 'CREATED' }));
        expect(reads()).toBe(before);
        await act(async () => announceSaved({ purpose: 'CLIENT_REQUEST_FILE', targetId: 'r-1', recordId: 'x', kind: 'CREATED' }));
        expect(reads()).toBe(before + 1);
    });

    it('keeps what was typed when the server refuses the file', async () => {
        mockBegin.mockRejectedValueOnce(new Error('You already have three unfinished uploads.'));
        serve();
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        await screen.findByText(ACCEPTED);
        choose(sized('ledger.pdf', 'application/pdf', 26 * MB));
        fireEvent.change(document.getElementById('client-request-file-title')!, { target: { value: 'Ledger' } });
        fireEvent.submit(document.getElementById('client-request-upload')!);
        await waitFor(() => expect(document.getElementById('client-request-upload-submit')).toBeEnabled());
        expect((document.getElementById('client-request-file-title') as HTMLInputElement).value).toBe('Ledger');
    });

    it('brings the unfinished files into sight when one keeps the request from being submitted', async () => {
        const fetchMock = serve();
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        fireEvent.click(await screen.findByRole('button', { name: t.submit }));
        fireEvent.change(document.getElementById('client-request-note')!, { target: { value: 'Done' } });
        fetchMock.mockImplementationOnce(async () => ({
            ok: false, status: 409, json: async () => ({ error: { message: 'A file is still on its way.', details: { reason: 'FILE_ON_ITS_WAY' } } }),
        }) as unknown as Response);
        fireEvent.click(document.getElementById('client-request-submit-confirm')!);
        await waitFor(() => expect(mockOffer).toHaveBeenCalledTimes(1));
        expect(document.getElementById('client-request-submit-form')).toBeInTheDocument();
    });

    it('takes a ZIP as Windows names it, where a ZIP is accepted', () => {
        const zip = { type: 'application/x-zip-compressed' };
        expect(refusalBeforeSending(zip, { acceptedTypes: ['application/zip'] })).toBeNull();
        expect(refusalBeforeSending(zip, { acceptedTypes: ['application/pdf'] })).toBe('WRONG_TYPE');
    });

    it("says plainly that a file was found unsafe before, in place of the server's code", async () => {
        serve({ status: 400, body: { error: { code: 'BAD_REQUEST', message: 'FILE_INFECTED' } } });
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        await screen.findByText(ACCEPTED);
        choose(sized('ledger.pdf', 'application/pdf', 1024));
        fireEvent.submit(document.getElementById('client-request-upload')!);
        await waitFor(() =>
            expect(document.getElementById('client-request-upload-refused')?.textContent).toBe(t.uploadRefused.infected),
        );
        expect(screen.queryByText('FILE_INFECTED')).toBeNull();
    });

    it('words a type the server refuses, naming what is accepted', async () => {
        serve({ status: 400, body: { error: { code: 'BAD_REQUEST', message: 'FILE_TYPE_NOT_ALLOWED' } } });
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        await screen.findByText(ACCEPTED);
        choose(sized('notes.csv', 'text/csv', 1024));
        fireEvent.submit(document.getElementById('client-request-upload')!);
        await waitFor(() =>
            expect(document.getElementById('client-request-upload-refused')?.textContent).toBe(
                t.uploadRefused.wrongType.replace('{types}', 'PDF, CSV, images'),
            ),
        );
    });
});

describe('a file found infected', () => {
    const base = {
        kind: 'FILE' as const,
        url: null,
        fileName: 'ledger.pdf',
        sizeBytes: 1024,
        addedBy: { id: 'me', name: 'Me' },
        createdAt: '2026-12-01T00:00:00.000Z',
        accepted: false,
    };

    it('is named and labelled, never linked; any other one links to its download', () => {
        render(
            <RequestItemList
                idPrefix="items"
                downloadHref={(i) => `/download/${i.id}`}
                items={[
                    { ...base, id: 'flagged', title: 'Flagged file', safety: 'FLAGGED' },
                    { ...base, id: 'clean', title: 'Clean file', safety: 'AVAILABLE' },
                ]}
            />,
        );
        expect(screen.getByText('Flagged file').closest('a')).toBeNull();
        expect(screen.getByText(en.requestItems.flagged)).toBeInTheDocument();
        expect(screen.getByText('Clean file').closest('a')?.getAttribute('href')).toBe('/download/clean');
    });
});

describe('the rules behind the words', () => {
    it('reads a refusal by its code and nothing else', () => {
        expect(uploadRefusalOf({ error: { message: 'FILE_INFECTED' } })).toBe('INFECTED');
        expect(uploadRefusalOf({ error: 'FILE_TYPE_NOT_ALLOWED' })).toBe('WRONG_TYPE');
        expect(uploadRefusalOf({ error: { message: 'Request not found' } })).toBeNull();
        expect(uploadRefusalOf(null)).toBeNull();
    });

    it('knows a refusal before sending only from the limits it was given', () => {
        const limits = { acceptedTypes: ['application/pdf'] };
        expect(refusalBeforeSending({ type: 'text/html' }, limits)).toBe('WRONG_TYPE');
        expect(refusalBeforeSending({ type: '' }, limits)).toBeNull();
        expect(refusalBeforeSending({ type: 'application/pdf' }, limits)).toBeNull();
    });

    it('names each kind once, and a type it has no name for as itself', () => {
        expect(acceptedKinds(['image/png', 'application/pdf', 'image/gif', 'application/x-custom'])).toEqual([
            'pdf',
            'image',
            'application/x-custom',
        ]);
    });
});
