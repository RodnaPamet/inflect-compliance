/**
 * Infleqt Audit 3H (#6241; owner decisions 77, 78 and 188) — what a client user
 * is told about an upload, and what both sides see of a file found infected.
 *
 *   - the limits are stated under the file field, read from the server's view;
 *   - a file over the limit is refused in place before anything is sent;
 *   - a refusal the server sends (too large, wrong type, flagged as unsafe) is
 *     said in place, in plain words, not as a passing toast or a code;
 *   - a flagged file is named and labelled, never linked to a download that
 *     would refuse; every other one links, and nothing is said of a check.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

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
    mockLocale = 'en';
});

import { ClientRequestDetail } from '@/components/client/ClientRequestDetail';
import { RequestItemList } from '@/components/evidence-requests/RequestItemList';
import type { ClientRequestDetail as Detail } from '@/components/client/client-request-types';
import { acceptedKinds, refusalBeforeSending, sizeText, uploadRefusalOf } from '@/components/client/upload-limits';
import en from '../../messages/en.json';

const t = en.clientRequests;
const MB = 1024 * 1024;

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
        uploadLimits: { maxBytes: 50 * MB, acceptedTypes: ['application/pdf', 'text/csv', 'image/png', 'image/jpeg'] },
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
    it('states the size and the kinds accepted under the file field', async () => {
        serve();
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        expect(await screen.findByText('Up to 50 MB. Accepted: PDF, CSV, images.')).toBeInTheDocument();
        expect((document.getElementById('client-request-file') as HTMLInputElement).accept).toBe(
            'application/pdf,text/csv,image/png,image/jpeg',
        );
    });

    it("writes a limit of gigabytes the reader's way", async () => {
        const limited = { ...detail(), uploadLimits: { maxBytes: 1536 * MB, acceptedTypes: ['application/pdf'] } };
        global.fetch = jest.fn(async (input: RequestInfo | URL) => ({
            ok: true,
            status: 200,
            json: async () => (String(input).endsWith('/comments') ? { threads: [], truncated: false, canComment: false } : limited),
        })) as unknown as typeof fetch;
        mockLocale = 'bg';
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        expect(await screen.findByText('Up to 1,5 GB. Accepted: PDF.')).toBeInTheDocument();
    });

    it('refuses a file over the limit in place, and sends nothing', async () => {
        const fetchMock = serve();
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        await screen.findByText('Up to 50 MB. Accepted: PDF, CSV, images.');
        choose(sized('ledger.pdf', 'application/pdf', 60 * MB));
        expect(document.getElementById('client-request-upload-refused')?.textContent).toBe(
            t.uploadRefused.tooLarge.replace('{size}', '50 MB'),
        );
        fireEvent.submit(document.getElementById('client-request-upload')!);
        await new Promise((r) => setTimeout(r, 0));
        expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toBe(false);
    });

    it('takes a ZIP as Windows names it, where a ZIP is accepted', () => {
        const zip = { size: 1024, type: 'application/x-zip-compressed' };
        expect(refusalBeforeSending(zip, { maxBytes: MB, acceptedTypes: ['application/zip'] })).toBeNull();
        expect(refusalBeforeSending(zip, { maxBytes: MB, acceptedTypes: ['application/pdf'] })).toBe('WRONG_TYPE');
    });

    it("says plainly that a file was found unsafe before, in place of the server's code", async () => {
        serve({ status: 400, body: { error: { code: 'BAD_REQUEST', message: 'FILE_INFECTED' } } });
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        await screen.findByText('Up to 50 MB. Accepted: PDF, CSV, images.');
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
        await screen.findByText('Up to 50 MB. Accepted: PDF, CSV, images.');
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
        expect(uploadRefusalOf({ error: { message: 'FILE_TOO_LARGE' } })).toBe('TOO_LARGE');
        expect(uploadRefusalOf({ error: 'FILE_TYPE_NOT_ALLOWED' })).toBe('WRONG_TYPE');
        expect(uploadRefusalOf({ error: { message: 'Request not found' } })).toBeNull();
        expect(uploadRefusalOf(null)).toBeNull();
    });

    it('knows a refusal before sending only from the limits it was given', () => {
        const limits = { maxBytes: 10, acceptedTypes: ['application/pdf'] };
        expect(refusalBeforeSending({ size: 11, type: 'application/pdf' }, limits)).toBe('TOO_LARGE');
        expect(refusalBeforeSending({ size: 5, type: 'text/html' }, limits)).toBe('WRONG_TYPE');
        expect(refusalBeforeSending({ size: 5, type: '' }, limits)).toBeNull();
        expect(refusalBeforeSending({ size: 10, type: 'application/pdf' }, limits)).toBeNull();
    });

    it('names each kind once, and a type it has no name for as itself', () => {
        expect(acceptedKinds(['image/png', 'application/pdf', 'image/gif', 'application/x-custom'])).toEqual([
            'pdf',
            'image',
            'application/x-custom',
        ]);
        expect(sizeText(50 * MB, 'en')).toBe('50 MB');
        expect(sizeText(1.5 * MB, 'en')).toBe('1.5 MB');
        expect(sizeText(500 * 1024, 'en')).toBe('500 KB');
        expect(sizeText(2048 * MB, 'en')).toBe('2 GB');
        expect(sizeText(1536 * MB, 'bg')).toBe('1,5 GB');
        expect(sizeText(5 * 1024 ** 4, 'en')).toBe('5 TB');
    });
});
