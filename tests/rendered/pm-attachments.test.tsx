/**
 * Files on a work item and its comments, in the browser (Islestone module A31c;
 * Islestone's `tests/rendered/work-item-attachments.test.tsx`, sub-phase 4.4b,
 * same licensor; its owner decisions 453, 456 and 460), in English and
 * Bulgarian:
 *
 *   - each file by the state the server gave it: a held one is named and never
 *     offered for download or preview;
 *   - "Attach files", a drop, a paste and "Remove" only where the server's
 *     answer offers them; a removal waits for the undo toast;
 *   - an upload's row: its progress, "Stop", the server's refusal;
 *   - the list is read again while a file is being checked;
 *   - a comment is posted with the files sent for it, never while one is still
 *     on its way;
 *   - an image's preview is its stripped copy, a PDF's its first pages from this
 *     app's own worker, and one that fails offers the download;
 *   - the list's paperclip count;
 *   - a held file is checked again or allowed (A32c; Islestone's owner decisions
 *     462 and 520) only where the server's answer offers it, and one that was
 *     allowed says so and is never previewed.
 *
 * Uppy and pdf.js are stand-ins that keep what they are given: no test here
 * sends a byte or draws a page.
 */
import * as React from 'react';
import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/work-items/WEB-1',
    useSearchParams: () => new URLSearchParams(),
}));
// The chunks loaded on demand, at once.
jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType>) => {
    const Lazy = React.lazy(async () => ({ default: await load() }));
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});
jest.mock('@/components/pm/item-text/ItemTextEditor', () => ({
    ItemTextEditor: ({ label, onChange }: { label: string; onChange: (doc: unknown) => void }) => (
        <textarea aria-label={label} onChange={(e) => onChange({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: e.target.value }] }] })} />
    ),
}));
interface UppyFile {
    id: string;
    name: string;
    meta: Record<string, unknown>;
}
type Handler = (file: UppyFile, detail: unknown) => void;
const mockUppy = { options: null as unknown, tus: null as unknown, files: new Map<string, UppyFile>(), on: new Map<string, Handler>(), removed: [] as string[], destroyed: 0 };
jest.mock('@uppy/tus', () => ({ __esModule: true, default: class Tus {} }), { virtual: false });
jest.mock('@uppy/core', () => ({
    __esModule: true,
    default: class {
        constructor(options: unknown) {
            mockUppy.options = options;
        }
        use(_plugin: unknown, options: unknown) {
            mockUppy.tus = options;
        }
        on(event: string, handler: Handler) {
            mockUppy.on.set(event, handler);
        }
        addFile(file: { name: string; meta: Record<string, unknown> }) {
            const id = `uppy-${file.name}`;
            if (mockUppy.files.has(id)) throw new Error('duplicate');
            mockUppy.files.set(id, { id, name: file.name, meta: file.meta });
            return id;
        }
        getFile(id: string) {
            return mockUppy.files.get(id);
        }
        removeFile(id: string) {
            mockUppy.files.delete(id);
            mockUppy.removed.push(id);
        }
        destroy() {
            mockUppy.destroyed += 1;
        }
    },
}));

const mockPdf = { pages: 7, fails: false, workerSrc: '', asked: null as unknown, destroyed: 0 };
jest.mock('pdfjs-dist', () => ({
    GlobalWorkerOptions: {
        set workerSrc(src: string) {
            mockPdf.workerSrc = src;
        },
    },
    getDocument: (source: unknown) => {
        mockPdf.asked = source;
        const page = { getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }), render: () => ({ promise: Promise.resolve() }) };
        return {
            promise: mockPdf.fails ? Promise.reject(new Error('not a PDF')) : Promise.resolve({ numPages: mockPdf.pages, getPage: async () => page }),
            destroy: async () => {
                mockPdf.destroyed += 1;
            },
        };
    },
}));

import { AttachmentsPanel } from '@/components/pm/work-items/attachments/AttachmentsPanel';
import { CHECKING_POLL_MS } from '@/components/pm/work-items/data/use-attachments';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { CommentsPanel } from '@/components/pm/work-items/detail/collab-panels';
import { useWorkItemColumns } from '@/components/pm/work-items/use-work-item-columns';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { AttachmentData } from '@/lib/pm/files/attachments';
import type { WorkItemAffordances, WorkItemRow, WorkItemViewConfig } from '@/lib/pm/work-items/types';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { bindDateLocale } from '@inflect/ui/lib/format-date';

interface Call {
    method: string;
    path: string;
    body: unknown;
}
type Routes = Record<string, unknown | (() => unknown)>;

function installFetch(routes: Routes): Call[] {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^.*\/api\/t\/acme/, '');
        const method = init?.method ?? 'GET';
        calls.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
        const route = routes[`${method} ${path}`];
        const text = JSON.stringify(typeof route === 'function' ? (route as () => unknown)() : (route ?? { error: { code: 'NO_ROUTE', message: `${method} ${path}` } }));
        const status = route === undefined ? 500 : 200;
        return { ok: status < 400, status, url: path, headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}

const CONFIG: WorkItemViewConfig = { projects: [], teams: [], states: [], types: [], labels: [], customFields: [], cycles: [], milestones: [], fieldSetEntries: [] };
const AFFORDANCES: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: true, files: true };

function renderPm(ui: React.ReactElement, affordances = AFFORDANCES) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider
                value={{
                    userId: 'u-ana',
                    tenantId: 't-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'EDITOR',
                    membershipRole: 'EDITOR',
                    permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: true },
                    appPermissions: withModuleRoles(getPermissionsForRole('EDITOR'), { PM: 'MEMBER' } as never),
                    modules: { processCanvas: false, pm: true },
                }}
            >
                <WorkConfigProvider config={CONFIG} affordances={affordances}>
                    <main>{ui}</main>
                </WorkConfigProvider>
                <Toaster />
            </TenantProvider>
        </SWRConfig>,
    );
}

const file = (id: string, over: Partial<AttachmentData> = {}): AttachmentData => ({
    id,
    fileName: `${id}.pdf`,
    byteCount: 1536,
    state: 'available',
    preview: 'pdf',
    thumbnail: false,
    imageWidth: null,
    imageHeight: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    createdBy: { id: 'u-bob', name: 'Bob' },
    removable: true,
    allowed: false,
    allowable: false,
    recheckable: false,
    ...over,
});
const FILES = [
    file('plan'),
    file('photo', { fileName: 'photo.png', preview: 'image', thumbnail: true, createdBy: { id: 'u-gone', name: null }, removable: false }),
    file('bad', { fileName: 'bad.exe', state: 'quarantined', preview: null }),
    file('odd', { fileName: 'odd.bin', state: 'unchecked', preview: null }),
];
const PATH = '/pm/work-items/w-1/attachments';
const COMMENTS = '/pm/work-items/w-1/comments';
const MEMBERS = { 'GET /pm/members': [{ id: 'u-ana', name: 'Ana', email: null }, { id: 'u-bob', name: 'Bob', email: null }] };
const answer = (attachments: AttachmentData[], viewer = { attach: true, attachToComment: true }) => ({ attachments, viewer });
const comment = (attachments: AttachmentData[]) => ({
    id: 'c-1',
    workItemId: 'w-1',
    authorUserId: 'u-bob',
    body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'See the drawing.' }] }] },
    editedAt: null,
    createdAt: '2026-12-02T10:00:00.000Z',
    affordances: { edit: false, delete: false, markAnswer: false },
    attachments,
});
const chosen = (name: string) => new File(['four'], name, { type: 'application/pdf' });
const sent = (calls: Call[], method: string) => calls.filter((c) => c.method === method);
const say = (event: string, name: string, detail: unknown) => act(() => mockUppy.on.get(event)!(mockUppy.files.get(`uppy-${name}`)!, detail));
const itemPanel = <AttachmentsPanel workItemId="w-1" />;
const commentsPanel = <CommentsPanel item={{ id: 'w-1', projectId: 'p-1', assigneeId: null, stateCategory: 'STARTED' }} canComment answer={{ commentId: null, onMark: jest.fn() }} />;

beforeEach(() => {
    mockLocale = 'en';
    bindDateLocale('en');
    Object.assign(mockUppy, { options: null, tus: null, files: new Map(), on: new Map(), removed: [], destroyed: 0 });
});
afterEach(() => {
    jest.useRealTimers();
    __resetPendingUndoToastsForTest();
});

describe("an item's files", () => {
    it('are shown by their state, and a held one is never offered', async () => {
        installFetch({ ...MEMBERS, [`GET ${PATH}`]: answer(FILES) });
        const { container } = renderPm(itemPanel);
        const [plan, photo, bad, odd] = within(await screen.findByRole('list', { name: 'Attachments' })).getAllByRole('listitem');

        expect(plan).toHaveTextContent('1.5 KB · Bob · ');
        expect(within(plan!).getByRole('link', { name: 'Download plan.pdf' })).toHaveAttribute('href', '/api/t/acme/pm/files/plan?as=download');
        expect(within(plan!).getByRole('button', { name: 'Preview plan.pdf' })).toBeInTheDocument();
        expect(within(plan!).getByRole('button', { name: 'Remove plan.pdf' })).toBeInTheDocument();

        expect(photo!.querySelector('img')).toHaveAttribute('src', '/api/t/acme/pm/files/photo?as=thumbnail');
        expect(photo).toHaveTextContent('A former member');
        expect(within(photo!).queryByRole('button', { name: /Remove/ })).toBeNull();

        expect(bad).toHaveTextContent('Held: the malware check found something in this file.');
        expect(odd).toHaveTextContent('Held: this file could not be checked for malware.');
        expect(within(bad!).queryByRole('link')).toBeNull();
        expect(within(odd!).queryByRole('link')).toBeNull();
        expect(within(bad!).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Remove bad.exe']);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('take no file from a reader the server lets attach nothing', async () => {
        installFetch({ ...MEMBERS, [`GET ${PATH}`]: answer([], { attach: false, attachToComment: false }) });
        renderPm(itemPanel);
        expect(await screen.findByText('No files attached')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
        const section = screen.getByRole('region', { name: 'Attachments' });
        const drop = createEvent.drop(section, { dataTransfer: { types: ['Files'], files: [chosen('plan.pdf')] } });
        fireEvent(section, drop);
        expect(drop.defaultPrevented).toBe(false);
        expect(mockUppy.options).toBeNull();
    });

    it('are removed through the undo toast: Undo sends nothing', async () => {
        const calls = installFetch({ ...MEMBERS, [`GET ${PATH}`]: answer([file('plan')]) });
        renderPm(itemPanel);
        fireEvent.click(await screen.findByRole('button', { name: 'Remove plan.pdf' }));
        expect(await screen.findByText('Removed plan.pdf')).toBeInTheDocument();
        expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        expect(await screen.findByRole('button', { name: 'Remove plan.pdf' })).toBeInTheDocument();
        expect(sent(calls, 'DELETE')).toEqual([]);
    });

    it('are read again while one is being checked, and no longer once none is', async () => {
        jest.useFakeTimers();
        let reads = 0;
        installFetch({ ...MEMBERS, [`GET ${PATH}`]: () => answer([file('new', { state: (reads += 1) === 1 ? 'checking' : 'available' })]) });
        renderPm(itemPanel);
        await act(() => jest.advanceTimersByTimeAsync(50));
        expect(screen.getByText('Checking for malware…')).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Download new.pdf' })).toBeNull();
        await act(() => jest.advanceTimersByTimeAsync(CHECKING_POLL_MS + 50));
        expect(screen.getByRole('link', { name: 'Download new.pdf' })).toBeInTheDocument();
        await act(() => jest.advanceTimersByTimeAsync(CHECKING_POLL_MS * 4));
        expect(reads).toBe(2);
    });

    it('read in Bulgarian', async () => {
        mockLocale = 'bg';
        bindDateLocale('bg');
        installFetch({ ...MEMBERS, [`GET ${PATH}`]: answer(FILES) });
        const { container } = renderPm(itemPanel);
        const list = await screen.findByRole('list', { name: 'Прикачени файлове' });
        expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('1,5 KB · Bob · ');
        expect(within(list).getByRole('link', { name: 'Изтегляне на plan.pdf' })).toBeInTheDocument();
        expect(within(list).getByText(/проверката откри зловреден код/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Прикачване на файлове' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });
});

describe('a held file', () => {
    const HELD = [
        file('bad', { fileName: 'bad.exe', state: 'quarantined', preview: null, allowable: true, recheckable: true }),
        file('odd', { fileName: 'odd.bin', state: 'unchecked', preview: null, recheckable: true }),
        file('fine', { fileName: 'fine.bin', preview: null, allowed: true }),
    ];
    const open = async (more: Routes = {}) => {
        const state = { attachments: HELD };
        const calls = installFetch({ ...MEMBERS, [`GET ${PATH}`]: () => answer(state.attachments), ...more });
        const view = renderPm(itemPanel);
        await screen.findByRole('button', { name: 'Check again: odd.bin' });
        return { calls, state, ...view };
    };

    it('offers each act where the server does, and one that was allowed is only downloaded', async () => {
        const { container } = await open();
        const [bad, odd, fine] = within(screen.getByRole('list', { name: 'Attachments' })).getAllByRole('listitem');
        expect(within(bad!).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Check again: bad.exe', 'Allow this file: bad.exe', 'Remove bad.exe']);
        expect(within(odd!).queryByRole('button', { name: /Allow/ })).toBeNull();
        expect(fine).toHaveTextContent('Allowed by an owner without a clean malware check. Download only.');
        expect(within(fine!).getByRole('link', { name: 'Download fine.bin' })).toBeInTheDocument();
        expect(within(fine!).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Remove fine.bin']);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('is checked again, and the list then shows it being checked', async () => {
        const { calls, state } = await open({ 'POST /pm/files/odd/recheck': { queued: true } });
        state.attachments = [file('odd', { fileName: 'odd.bin', state: 'checking', preview: null })];
        fireEvent.click(screen.getByRole('button', { name: 'Check again: odd.bin' }));
        expect(await screen.findByText('odd.bin will be checked again.')).toBeInTheDocument();
        expect(await screen.findByText('Checking for malware…')).toBeInTheDocument();
        expect(sent(calls, 'POST')).toMatchObject([{ path: '/pm/files/odd/recheck' }]);
    });

    it('is allowed with a reason, never without one', async () => {
        const { calls, state } = await open({ 'POST /pm/files/bad/allow': { allowed: true } });
        fireEvent.click(screen.getByRole('button', { name: 'Allow this file: bad.exe' }));
        const dialog = await screen.findByRole('dialog', { name: 'Allow this file' });
        expect(await axe(dialog)).toHaveNoViolations();
        const reason = within(dialog).getByRole('textbox', { name: /Why this file is safe/ });
        fireEvent.change(reason, { target: { value: '   safe    ' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Allow this file' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('Give a reason of at least 10 characters.');
        expect(sent(calls, 'POST')).toEqual([]);

        state.attachments = [file('bad', { fileName: 'bad.exe', preview: null, allowed: true })];
        fireEvent.change(reason, { target: { value: ' Our own installer, built today. ' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Allow this file' }));
        expect(await screen.findByRole('link', { name: 'Download bad.exe' })).toBeInTheDocument();
        expect(sent(calls, 'POST')).toEqual([{ method: 'POST', path: '/pm/files/bad/allow', body: { reason: 'Our own installer, built today.' } }]);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('reads in Bulgarian', async () => {
        mockLocale = 'bg';
        bindDateLocale('bg');
        installFetch({ ...MEMBERS, [`GET ${PATH}`]: answer(HELD) });
        renderPm(itemPanel);
        fireEvent.click(await screen.findByRole('button', { name: 'Разрешаване на файла: bad.exe' }));
        expect(await screen.findByRole('dialog', { name: 'Разрешаване на файла' })).toHaveTextContent('Поне 10 знака. Пази се с файла.');
        expect(screen.getByText(/^Разрешен от собственик/)).toBeInTheDocument();
    });
});

describe('an upload', () => {
    const open = async (attachments: AttachmentData[] = []) => {
        const state = { attachments };
        const calls = installFetch({ ...MEMBERS, [`GET ${PATH}`]: () => answer(state.attachments) });
        const view = renderPm(itemPanel);
        await screen.findByRole('button', { name: 'Attach files' });
        return { calls, state, ...view };
    };

    it('starts from the button with what the route reads, shows its progress, and gives way to the attached file', async () => {
        const { state, container } = await open();
        expect(screen.getByText('No files attached. Choose, drop or paste them here')).toBeInTheDocument();
        fireEvent.change(screen.getByTestId('pm-attach-input'), { target: { files: [chosen('plan.pdf')] } });
        const bar = await screen.findByRole('progressbar', { name: 'Uploading plan.pdf' });
        expect(mockUppy.options).toMatchObject({ autoProceed: true, meta: { parent: 'WORK_ITEM', workItemId: 'w-1' } });
        expect(mockUppy.tus).toMatchObject({ endpoint: '/api/t/acme/pm/uploads', chunkSize: 5_242_880, allowedMetaFields: ['filename', 'parent', 'workItemId'] });
        expect(mockUppy.files.get('uppy-plan.pdf')!.meta).toEqual({ filename: 'plan.pdf' });
        say('upload-progress', 'plan.pdf', { bytesUploaded: 1, bytesTotal: 4 });
        expect(bar).toHaveAttribute('aria-valuenow', '25');
        expect(await axe(container)).toHaveNoViolations();

        state.attachments = [file('plan', { state: 'checking' })];
        say('upload-success', 'plan.pdf', { uploadURL: '/api/t/acme/pm/uploads/up-1' });
        expect(await screen.findByText('Checking for malware…')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('list', { name: 'Files being uploaded' })).toBeNull());
    });

    it('starts from a drop and from a paste, but leaves pasted text alone', async () => {
        await open();
        const section = screen.getByRole('region', { name: 'Attachments' });
        fireEvent.drop(section, { dataTransfer: { types: ['Files'], files: [chosen('dropped.pdf')] } });
        expect(await screen.findByText('dropped.pdf')).toBeInTheDocument();
        fireEvent.paste(section, { clipboardData: { types: ['Files'], files: [chosen('pasted.png')] } });
        expect(await screen.findByText('pasted.png')).toBeInTheDocument();
        const cells = createEvent.paste(section, { clipboardData: { types: ['text/plain', 'text/html', 'Files'], files: [chosen('cells.png')] } });
        fireEvent(section, cells);
        expect(cells.defaultPrevented).toBe(false);
        expect([...mockUppy.files.keys()]).toEqual(['uppy-dropped.pdf', 'uppy-pasted.png']);
    });

    it("says the server's reason when it is refused, and is stopped or forgotten by its button", async () => {
        const { unmount } = await open();
        fireEvent.change(screen.getByTestId('pm-attach-input'), { target: { files: [chosen('big.pdf'), chosen('slow.pdf')] } });
        await screen.findByText('big.pdf');
        const refused = { error: { message: 'This file is larger than the workspace allows.' } };
        say('upload-error', 'big.pdf', { originalResponse: { getStatus: () => 413, getBody: () => JSON.stringify(refused) } });
        expect(screen.getByRole('alert')).toHaveTextContent('This file is larger than the workspace allows.');
        fireEvent.click(screen.getByRole('button', { name: 'Stop uploading slow.pdf' }));
        expect(mockUppy.removed).toEqual(['uppy-slow.pdf']);
        expect(screen.queryByText('slow.pdf')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss big.pdf' }));
        expect(screen.queryByRole('alert')).toBeNull();
        unmount();
        expect(mockUppy.destroyed).toBe(1);
    });
});

describe('a preview', () => {
    const open = async (name: string) => {
        installFetch({ ...MEMBERS, [`GET ${PATH}`]: answer(FILES) });
        renderPm(itemPanel);
        fireEvent.click(await screen.findByRole('button', { name: `Preview ${name}` }));
        return screen.findByRole('dialog', { name });
    };
    const narrow = window.matchMedia;
    beforeEach(() => {
        Object.assign(mockPdf, { pages: 7, fails: false, workerSrc: '', asked: null, destroyed: 0 });
        // A wide window, where a dialog has its close button.
        window.matchMedia = ((query: string) => ({ ...narrow(query), matches: /min-width/.test(query) })) as typeof window.matchMedia;
    });
    afterEach(() => {
        window.matchMedia = narrow;
    });

    it("of an image is its stripped copy, and one that does not load offers the download", async () => {
        const dialog = await open('photo.png');
        const image = await within(dialog).findByRole('img', { name: 'photo.png' });
        expect(image).toHaveAttribute('src', '/api/t/acme/pm/files/photo?as=preview');
        fireEvent.error(image);
        expect(within(dialog).getByRole('alert')).toHaveTextContent('This file cannot be previewed here.');
        expect(within(dialog).getByRole('link', { name: 'Download' })).toHaveAttribute('href', '/api/t/acme/pm/files/photo?as=download');
    });

    it("of a PDF is its first five pages, read from this app and drawn by its own worker", async () => {
        const dialog = await open('plan.pdf');
        expect(await within(dialog).findByText('The first 5 of 7 pages are shown. Download the file to read the rest.')).toBeInTheDocument();
        expect(within(dialog).getAllByRole('img').map((c) => c.getAttribute('aria-label'))).toEqual([1, 2, 3, 4, 5].map((n) => `Page ${n} of 7 of plan.pdf`));
        expect(mockPdf.workerSrc).toBe('/vendor/pdfjs/6.5.438/pdf.worker.min.js');
        expect(mockPdf.asked).toMatchObject({ url: '/api/t/acme/pm/files/plan?as=preview', enableXfa: false });
        expect(await axe(dialog)).toHaveNoViolations();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(mockPdf.destroyed).toBe(1));
    });

    it('of a PDF pdf.js cannot read offers the download', async () => {
        mockPdf.fails = true;
        const dialog = await open('plan.pdf');
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('This file cannot be previewed here.');
        expect(within(dialog).getByRole('link', { name: 'Download' })).toBeInTheDocument();
    });
});

describe("a comment's files", () => {
    it('are listed under it, and removed by the id of the comment they are on', async () => {
        installFetch({ ...MEMBERS, [`GET ${COMMENTS}`]: { items: [comment([file('drawing')])], pageInfo: { hasNextPage: false } } });
        renderPm(commentsPanel);
        const list = await screen.findByRole('list', { name: "Files attached to Bob's comment" });
        fireEvent.click(within(list).getByRole('button', { name: 'Remove drawing.pdf' }));
        expect(await screen.findByText('Removed drawing.pdf')).toBeInTheDocument();
        expect(screen.queryByRole('list', { name: "Files attached to Bob's comment" })).toBeNull();
    });

    it('are sent while it is written, and it is posted with those that finished, never before', async () => {
        const calls = installFetch({ ...MEMBERS, [`GET ${PATH}`]: answer([]), [`GET ${COMMENTS}`]: { items: [], pageInfo: { hasNextPage: false } }, [`POST ${COMMENTS}`]: { id: 'c-2' } });
        renderPm(commentsPanel);
        fireEvent.click(await screen.findByRole('button', { name: 'Write a comment' }));
        fireEvent.change(await screen.findByRole('textbox', { name: 'Write a comment' }), { target: { value: 'Here it is' } });
        await screen.findByRole('button', { name: 'Attach files' });
        const post = screen.getByRole('button', { name: 'Comment' });
        expect(post).toBeEnabled();
        fireEvent.change(screen.getByTestId('pm-attach-input'), { target: { files: [chosen('plan.pdf')] } });
        await screen.findByRole('progressbar', { name: 'Uploading plan.pdf' });
        expect(mockUppy.options).toMatchObject({ meta: { parent: 'COMMENT', workItemId: 'w-1' } });
        await waitFor(() => expect(post).toBeDisabled());
        say('upload-success', 'plan.pdf', { uploadURL: 'http://localhost/api/t/acme/pm/uploads/up-1' });
        expect(screen.getByText('Uploaded, 4 B')).toBeInTheDocument();
        await waitFor(() => expect(post).toBeEnabled());
        fireEvent.click(post);
        await waitFor(() => expect(sent(calls, 'POST')).toMatchObject([{ path: COMMENTS, body: { uploadIds: ['up-1'] } }]));
        // The editor and its files go once it is posted.
        await waitFor(() => expect(screen.queryByText('Uploaded, 4 B')).toBeNull());
    });

    it('are not asked for while the deployment keeps attachments closed', async () => {
        const { files: _open, ...closed } = AFFORDANCES;
        const calls = installFetch({ ...MEMBERS, [`GET ${COMMENTS}`]: { items: [], pageInfo: { hasNextPage: false } } });
        renderPm(commentsPanel, closed);
        fireEvent.click(await screen.findByRole('button', { name: 'Write a comment' }));
        await screen.findByRole('textbox', { name: 'Write a comment' });
        expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
        expect(calls.filter((c) => c.path === PATH)).toEqual([]);
    });
});

describe('the list', () => {
    function Titles({ rows }: { rows: Array<Partial<WorkItemRow>> }) {
        const title = useWorkItemColumns().find((c) => c.id === 'title')!;
        return (
            <>
                {rows.map((original) => (
                    <p key={original.id}>{(title.cell as (x: unknown) => React.ReactNode)({ row: { original } })}</p>
                ))}
            </>
        );
    }

    it("counts an item's own files beside its title, and shows nothing for none", async () => {
        installFetch(MEMBERS);
        renderPm(<Titles rows={[{ id: 'a', title: 'One', attachmentCount: 1 }, { id: 'b', title: 'Two', attachmentCount: 3 }, { id: 'c', title: 'None', attachmentCount: 0 }, { id: 'd', title: 'Closed' }]} />);
        expect(await screen.findByText('1 file attached')).toBeInTheDocument();
        expect(screen.getByText('3 files attached')).toBeInTheDocument();
        expect(screen.getAllByText(/attached/)).toHaveLength(2);
    });
});
