/**
 * #6287 — ONE EXTERNAL NIS2 ASSESSMENT: the page where a client's evidence is
 * dropped in.
 *
 *   • an administrator gets the dropzone; anybody else reads the files only;
 *   • each file says where its read stands, and a file that could not be read
 *     says WHY, in words — an unknown code still reads as a sentence;
 *   • "Read again" is offered only for a read that failed or could not reach
 *     the file, never for one that was read or held back by the guard;
 *   • removing a file goes through the undo window (Epic 67), with no DELETE
 *     sent at the click;
 *   • a ZIP shows unpacking, then names every file it held that was not taken,
 *     with its reason (#6294).
 */
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const walk = (root: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            root,
        );
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = walk(walk(en, ns), key);
            if (typeof v !== 'string') return key;
            if (params)
                for (const [p, val] of Object.entries(params))
                    v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        Object.assign(t, { has: (key: string) => typeof walk(walk(en, ns), key) === 'string' });
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/nis2-gap/external/a1',
    useSearchParams: () => new URLSearchParams(),
}));

const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => swr(key),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const sendInPieces = jest.fn();
jest.mock('@/lib/upload/any-size', () => ({
    ...jest.requireActual('@/lib/upload/any-size'),
    sendInPieces: (...args: unknown[]) => sendInPieces(...args),
}));
const triggerUndo = jest.fn();
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => ({ error: jest.fn(), success: jest.fn() }),
    useToastWithUndo: () => triggerUndo,
}));

import {
    ExternalAssessmentDetailClient,
    type ExternalAssessmentDetail,
    type ExternalAssessmentFile,
} from '@/app/t/[tenantSlug]/(app)/audits/nis2-gap/external/[assessmentId]/ExternalAssessmentDetailClient';

const fileRow = (id: string, status: ExternalAssessmentFile['status'], statusReason: string | null = null): ExternalAssessmentFile => ({
    id,
    originalName: `${id}.pdf`,
    status,
    statusReason,
    chunkCount: status === 'READY' ? 12 : 0,
    charCount: status === 'READY' ? 9000 : 0,
    sizeBytes: 2048,
    extractedAt: null,
    createdAt: '2026-12-10T10:00:00.000Z',
});

const detail: ExternalAssessmentDetail = {
    id: 'a1',
    title: 'Acme Ltd — NIS2 readiness',
    status: 'DRAFT',
    createdAt: '2026-12-10T09:00:00.000Z',
    files: [
        fileRow('ready', 'READY'),
        fileRow('failed', 'FAILED', 'TIMEOUT'),
        fileRow('held', 'WITHHELD', 'GUARD_WITHHELD'),
        fileRow('odd', 'UNREADABLE', 'SOMETHING_NEW'),
        fileRow('reading', 'PENDING'),
    ],
};

const fetchMock = jest.fn();

beforeEach(() => {
    swr.mockReturnValue({ data: detail, error: undefined, isLoading: false, mutate: jest.fn() });
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    triggerUndo.mockReset();
});
afterEach(cleanup);

describe('ExternalAssessmentDetailClient', () => {
    it("lists every file with where its read stands, and why a read did not succeed", () => {
        render(<ExternalAssessmentDetailClient tenantSlug="acme" assessmentId="a1" canRun />);
        const table = screen.getByTestId('nis2-external-files-table');
        expect(table).toHaveTextContent('ready.pdf');
        expect(table).toHaveTextContent('Read');
        expect(table).toHaveTextContent('Reading the document took too long');
        expect(table).toHaveTextContent('held back by the AI safety check');
        // A code the page has no sentence for still reads as one, naming it.
        expect(table).toHaveTextContent('The document could not be read (SOMETHING_NEW).');
        expect(screen.getByTestId('nis2-external-reading')).toBeInTheDocument();
    });

    it.each([['en', '2.8 GB'], ['bg', '2,8 GB']])('in %s a file of 3,000,000,000 bytes reads %s', (locale, said) => {
        const spy = jest.spyOn(jest.requireMock('next-intl') as { useLocale: () => string }, 'useLocale').mockReturnValue(locale);
        swr.mockReturnValue({
            data: { ...detail, files: [{ ...fileRow('ready', 'READY'), sizeBytes: 3_000_000_000 }] },
            error: undefined, isLoading: false, mutate: jest.fn(),
        });
        render(<ExternalAssessmentDetailClient tenantSlug="acme" assessmentId="a1" canRun />);
        expect(screen.getByTestId('nis2-external-files-table')).toHaveTextContent(said);
        spy.mockRestore();
    });

    it('offers "Read again" only for a failed or unreadable read', () => {
        render(<ExternalAssessmentDetailClient tenantSlug="acme" assessmentId="a1" canRun />);
        expect(screen.getByTestId('nis2-external-reread-failed')).toBeInTheDocument();
        expect(screen.getByTestId('nis2-external-reread-odd')).toBeInTheDocument();
        expect(screen.queryByTestId('nis2-external-reread-ready')).toBeNull();
        expect(screen.queryByTestId('nis2-external-reread-held')).toBeNull();
        expect(screen.queryByTestId('nis2-external-reread-reading')).toBeNull();
    });

    it('removes a file through the undo window, sending nothing at the click', () => {
        render(<ExternalAssessmentDetailClient tenantSlug="acme" assessmentId="a1" canRun />);
        fireEvent.click(screen.getByTestId('nis2-external-remove-ready'));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(triggerUndo).toHaveBeenCalledTimes(1);
        expect(triggerUndo.mock.calls[0][0].message).toBe('ready.pdf removed');
        // The row leaves the table while the window is open.
        expect(screen.queryByTestId('nis2-external-file-ready')).toBeNull();
    });

    it('offers an administrator the dropzone', () => {
        render(<ExternalAssessmentDetailClient tenantSlug="acme" assessmentId="a1" canRun />);
        expect(screen.getByTestId('nis2-external-dropzone')).toBeInTheDocument();
    });

    it('offers anybody else no write: no dropzone, no remove, no read again', () => {
        render(<ExternalAssessmentDetailClient tenantSlug="acme" assessmentId="a1" canRun={false} />);
        expect(screen.queryByTestId('nis2-external-dropzone')).toBeNull();
        expect(screen.queryByTestId('nis2-external-remove-ready')).toBeNull();
        expect(screen.queryByTestId('nis2-external-reread-failed')).toBeNull();
        expect(screen.getByTestId('nis2-external-files-table')).toHaveTextContent('ready.pdf');
    });

    it('offers no write once the assessment has stopped collecting evidence', () => {
        swr.mockReturnValue({ data: { ...detail, status: 'EVALUATING' }, error: undefined, isLoading: false, mutate: jest.fn() });
        render(<ExternalAssessmentDetailClient tenantSlug="acme" assessmentId="a1" canRun />);
        expect(screen.queryByTestId('nis2-external-dropzone')).toBeNull();
        expect(screen.queryByTestId('nis2-external-remove-ready')).toBeNull();
    });

    it('shows each archive unpacking, then names every file it did not take and why', () => {
        swr.mockReturnValue({
            data: {
                ...detail,
                archives: [
                    {
                        id: 'z1',
                        originalName: 'client-dump.zip',
                        status: 'UNPACKED',
                        statusReason: null,
                        entryCount: 3,
                        addedCount: 1,
                        duplicateCount: 1,
                        refusedCount: 1,
                        entries: [
                            { name: 'policies/isms.pdf', outcome: 'ADDED' },
                            { name: 'old/isms.pdf', outcome: 'DUPLICATE' },
                            { name: 'inner/more.zip', outcome: 'REFUSED', code: 'NESTED_ARCHIVE' },
                        ],
                        createdAt: '2026-12-11T09:00:00.000Z',
                        finishedAt: '2026-12-11T09:01:00.000Z',
                    },
                    {
                        id: 'z2',
                        originalName: 'pending.zip',
                        status: 'PENDING',
                        statusReason: null,
                        entryCount: 0,
                        addedCount: 0,
                        duplicateCount: 0,
                        refusedCount: 0,
                        entries: [],
                        createdAt: '2026-12-11T09:02:00.000Z',
                        finishedAt: null,
                    },
                    {
                        id: 'z3',
                        originalName: 'images.zip',
                        status: 'FAILED',
                        statusReason: 'NO_USABLE_ENTRY',
                        entryCount: 1,
                        addedCount: 0,
                        duplicateCount: 0,
                        refusedCount: 1,
                        entries: [{ name: 'photo.png', outcome: 'REFUSED', code: 'FILE_TYPE_NOT_ALLOWED' }],
                        createdAt: '2026-12-11T09:03:00.000Z',
                        finishedAt: '2026-12-11T09:03:10.000Z',
                    },
                ],
            },
            error: undefined,
            isLoading: false,
            mutate: jest.fn(),
        });
        render(<ExternalAssessmentDetailClient tenantSlug="acme" assessmentId="a1" canRun />);
        const unpacked = screen.getByTestId('nis2-external-archive-z1');
        expect(unpacked).toHaveTextContent('client-dump.zip');
        expect(unpacked).toHaveTextContent('Unpacked');
        expect(unpacked).toHaveTextContent('inner/more.zip — An archive inside the archive');
        expect(unpacked).toHaveTextContent('old/isms.pdf — already in the assessment');
        // A file that was taken is in the table below, not in the not-taken list.
        expect(unpacked).not.toHaveTextContent('policies/isms.pdf');
        expect(screen.getByTestId('nis2-external-archive-z2')).toHaveTextContent('Unpacking…');
        expect(screen.getByTestId('nis2-external-unpacking')).toBeInTheDocument();
        const failed = screen.getByTestId('nis2-external-archive-z3');
        expect(failed).toHaveTextContent('Not unpacked');
        expect(failed).toHaveTextContent('No document in the archive could be taken.');
    });

    it('says how far an archive is, and that it waits for room', () => {
        const waiting = {
            id: 'z1', originalName: 'client-dump.zip', status: 'PENDING' as const, statusReason: null, entryCount: 0, addedCount: 0,
            duplicateCount: 0, refusedCount: 0, entries: [], progress: { done: 3, total: 40 }, waitsForRoom: false, createdAt: '2026-12-11T09:00:00.000Z', finishedAt: null,
        };
        swr.mockReturnValue({
            data: { ...detail, archives: [waiting, { ...waiting, id: 'z2', waitsForRoom: true }, { ...waiting, id: 'z3', progress: null }] },
            error: undefined, isLoading: false, mutate: jest.fn(),
        });
        render(<ExternalAssessmentDetailClient tenantSlug="acme" assessmentId="a1" canRun />);
        const [first, second, third] = ['z1', 'z2', 'z3'].map((id) => screen.getByTestId(`nis2-external-archive-${id}`));
        expect(first).toHaveTextContent('3 of 40 files looked at');
        expect(first.querySelector('[role="progressbar"]')).toHaveAttribute('aria-label', 'Unpacking progress for client-dump.zip');
        expect(first).not.toHaveTextContent('Waiting for free space');
        expect(second).toHaveTextContent('Waiting for free space on the server.');
        // Its list of files was not read yet, so no number is made up.
        expect(third.querySelector('[role="progressbar"]')).toBeNull();
    });

    it('shows no archives section for an assessment without one', () => {
        render(<ExternalAssessmentDetailClient tenantSlug="acme" assessmentId="a1" canRun />);
        expect(screen.queryByTestId('nis2-external-archives')).toBeNull();
    });
});

describe('a file too large for one request', () => {
    const large = (name: string) => {
        const file = new File(['x'], name);
        Object.defineProperty(file, 'size', { value: 30 * 1024 * 1024 });
        return file;
    };
    const choose = async (file: File) => {
        sendInPieces.mockReset().mockResolvedValue(undefined);
        render(<ExternalAssessmentDetailClient tenantSlug="acme" assessmentId="a1" canRun />);
        fireEvent.change(document.getElementById('nis2-external-file-input')!, { target: { files: [file] } });
    };

    it('is handed to the uploads panel for this assessment', async () => {
        const file = large('report.pdf');
        await choose(file);
        expect(await screen.findByText('Sending. See Uploads.')).toBeInTheDocument();
        expect(sendInPieces).toHaveBeenCalledWith('/api/t/acme/uploads', file, { purpose: 'NIS2_EXTERNAL_FILE', targetId: 'a1' });
    });

    it('is handed over the same way when it is a ZIP, to be unpacked', async () => {
        const file = large('Everything.ZIP');
        await choose(file);
        expect(await screen.findByText('Sending. See Uploads.')).toBeInTheDocument();
        expect(sendInPieces).toHaveBeenCalledWith('/api/t/acme/uploads', file, { purpose: 'NIS2_EXTERNAL_ARCHIVE', targetId: 'a1' });
    });

    it('is promised a place: the text names no size', () => {
        render(<ExternalAssessmentDetailClient tenantSlug="acme" assessmentId="a1" canRun />);
        const zone = screen.getByTestId('nis2-external-dropzone');
        expect(zone).toHaveTextContent('of any size');
        expect(zone.textContent).not.toMatch(/\d+ ?MB/);
    });
});
