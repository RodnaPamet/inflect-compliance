/**
 * Files on a page or a canvas and on their comments, in the browser (Islestone
 * module A32c; Islestone's `tests/rendered/page-attachments.test.tsx`, sub-phase
 * 4.4c, same licensor). The list, the previews and the held file's acts are the
 * item's own components (`pm-attachments.test.tsx`); what is asserted here is
 * the page's part:
 *
 *   - every address is the page's: its list, its bytes, its uploads, the two
 *     acts of a held file, and a comment's file;
 *   - "Attach files" only where the server's answer lets this reader attach;
 *   - a comment is posted with the files sent for it, never while one is still
 *     on its way;
 *   - an image of the page's content goes to the page's uploads as one, answers the
 *     attachment the server made, and is waited for until it can be drawn (A32h);
 *   - nothing of it is shown or asked for while the deployment keeps
 *     attachments closed.
 *
 * Uppy is a stand-in that keeps what it is given: no test here sends a byte.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => 'en'));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/pages/pg-1',
    useSearchParams: () => new URLSearchParams(),
}));
// The chunks loaded on demand, at once: a component, or a module with a default one.
jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType | { default: React.ComponentType }>) => {
    const Lazy = React.lazy(async () => {
        const m = await load();
        return 'default' in m ? m : { default: m };
    });
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});
jest.mock('@/lib/tenant-context-provider', () => {
    const href = (path: string) => `/t/acme${path}`;
    const api = (path: string) => `/api/t/acme${path}`;
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }), useTenantHref: () => href, useTenantApiUrl: () => api };
});
jest.mock('@/components/pm/item-text/ItemTextEditor', () => ({
    ItemTextEditor: ({ label, onChange }: { label: string; onChange: (doc: unknown) => void }) => (
        <textarea aria-label={label} onChange={(e) => onChange({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: e.target.value }] }] })} />
    ),
}));
// The page's text is `pm-page-body.test.tsx`'s.
jest.mock('@/components/pm/pages/editor/PageBodySlot', () => ({ PageBodySlot: () => <div data-testid="body" /> }));

const mockToast = { error: jest.fn(), success: jest.fn() };
interface Undoable { message: string; action: () => Promise<unknown> }
const mockUndo = jest.fn<void, [Undoable]>();
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast, useToastWithUndo: () => mockUndo }));
const mockReads: Record<string, unknown> = {};
const mockAsked: string[] = [];
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: async (url: string) => {
        mockAsked.push(url);
        if (!(url in mockReads)) throw new Error(`unexpected read ${url}`);
        return mockReads[url];
    },
}));
const mockSend = jest.fn();
jest.mock('@/lib/pm/data/api-client', () => ({ ...jest.requireActual('@/lib/pm/data/api-client'), pmSend: (...args: unknown[]) => mockSend(...args) }));

type Handler = (file: { id: string }, detail: unknown) => void;
const mockUppy = { options: null as unknown, tus: null as unknown, files: new Map<string, { id: string; name: string }>(), on: new Map<string, Handler>() };
jest.mock('@uppy/tus', () => ({ __esModule: true, default: class Tus {} }));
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
        addFile(file: { name: string }) {
            const id = `uppy-${file.name}`;
            mockUppy.files.set(id, { id, name: file.name });
            return id;
        }
        getFile(id: string) {
            return mockUppy.files.get(id);
        }
        removeFile(id: string) {
            mockUppy.files.delete(id);
        }
        destroy() {
            mockUppy.files.clear();
        }
    },
}));

import { PageAttachmentsPanel } from '@/components/pm/pages/attachments/PageAttachmentsPanel';
import PageCommentsPanel from '@/components/pm/pages/comments/PageCommentsPanel';
import { pageImageStateOf, waitForPageImage } from '@/components/pm/pages/attachments/use-page-attachments';
import { PageView } from '@/components/pm/pages/PageView';
import { uploadPageImage } from '@/components/pm/work-items/data/use-uploads';
import { ATTACHMENT_ID_HEADER, type AttachmentData } from '@/lib/pm/files/attachments';
import type { PageDetail } from '@/lib/pm/pages/types';

const PAGE = '/api/t/acme/pm/pages/pg-1';
const at = '2026-12-01T10:00:00.000Z';
const file = (id: string, over: Partial<AttachmentData> = {}): AttachmentData => ({
    id,
    fileName: `${id}.pdf`,
    byteCount: 1536,
    state: 'available',
    preview: 'pdf',
    thumbnail: false,
    imageWidth: null,
    imageHeight: null,
    createdAt: at,
    createdBy: { id: 'u-bob', name: 'Bob' },
    removable: true,
    allowed: false,
    allowable: false,
    recheckable: false,
    ...over,
});
const list = (attachments: AttachmentData[], mayAttach = true) => ({ attachments, embedded: [] as AttachmentData[], viewer: { attach: mayAttach, attachToComment: mayAttach } });
const comment = (attachments: AttachmentData[]) => ({
    id: 'c-1',
    pageId: 'pg-1',
    parentCommentId: null,
    authorUserId: 'u-bob',
    body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'See the drawing.' }] }] },
    mentions: [],
    anchor: null,
    resolvedAt: null,
    resolvedByUserId: null,
    editedAt: null,
    attachments,
    createdAt: at,
    affordances: { edit: false, deleteBasis: null },
});
const comments = (attachments: AttachmentData[] | null) => ({ comments: attachments ? [comment(attachments)] : [], truncated: false, mayComment: true });
const DETAIL: PageDetail = {
    page: { id: 'pg-1', projectId: null, parentId: null, kind: 'TEXT', canvasKind: null, title: 'Spec', version: 1, createdByUserId: 'u-bob', createdAt: at, updatedAt: at, childCount: 0, affordances: undefined } as unknown as PageDetail['page'],
    scope: { kind: 'workspace' } as PageDetail['scope'],
    ancestors: [],
    level: 1,
    subpageFits: true,
    children: { pages: [], nextAfter: null },
    affordances: {} as PageDetail['affordances'],
};
const chosen = (name: string) => new File(['four'], name, { type: 'application/pdf' });
const say = (event: string, name: string, detail: unknown) => act(() => mockUppy.on.get(event)!(mockUppy.files.get(`uppy-${name}`)!, detail));
const show = (ui: React.ReactElement) =>
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <main>{ui}</main>
        </SWRConfig>,
    );

beforeEach(() => {
    jest.clearAllMocks();
    mockAsked.length = 0;
    for (const key of Object.keys(mockReads)) delete mockReads[key];
    mockReads['/api/t/acme/pm/members'] = [{ id: 'u-bob', name: 'Bob', email: null, role: 'MEMBER' }];
    mockSend.mockResolvedValue({});
    Object.assign(mockUppy, { options: null, tus: null, files: new Map(), on: new Map() });
});

describe("a page's files", () => {
    it("are read, shown and acted on at the page's own addresses", async () => {
        mockReads[`${PAGE}/attachments`] = list([
            file('plan'),
            file('photo', { fileName: 'photo.png', preview: 'image', thumbnail: true }),
            file('bad', { fileName: 'bad.exe', state: 'quarantined', preview: null, allowable: true, recheckable: true }),
        ]);
        const { container } = show(<PageAttachmentsPanel pageId="pg-1" />);
        const [plan, photo, bad] = within(await screen.findByRole('list', { name: 'Attachments' })).getAllByRole('listitem');
        expect(within(plan!).getByRole('link', { name: 'Download plan.pdf' })).toHaveAttribute('href', `${PAGE}/files/plan?as=download`);
        expect(photo!.querySelector('img')).toHaveAttribute('src', `${PAGE}/files/photo?as=thumbnail`);
        expect(within(bad!).queryByRole('link')).toBeNull();
        fireEvent.click(await within(bad!).findByRole('button', { name: 'Check again: bad.exe' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', `${PAGE}/files/bad/recheck`, {}));
        fireEvent.click(within(bad!).getByRole('button', { name: 'Allow this file: bad.exe' }));
        const dialog = await screen.findByRole('dialog', { name: 'Allow this file' });
        fireEvent.change(within(dialog).getByRole('textbox', { name: /Why this file is safe/ }), { target: { value: 'Our own installer.' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Allow this file' }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', `${PAGE}/files/bad/allow`, { reason: 'Our own installer.' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(within(photo!).getByRole('button', { name: 'Preview photo.png' }));
        expect(await screen.findByRole('img', { name: 'photo.png' })).toHaveAttribute('src', `${PAGE}/files/photo?as=preview`);
    });

    it('are attached with what the page route reads, and read again once one is', async () => {
        mockReads[`${PAGE}/attachments`] = list([]);
        show(<PageAttachmentsPanel pageId="pg-1" />);
        await screen.findByRole('button', { name: 'Attach files' });
        fireEvent.change(screen.getByTestId('pm-attach-input'), { target: { files: [chosen('plan.pdf')] } });
        await screen.findByRole('progressbar', { name: 'Uploading plan.pdf' });
        expect(mockUppy.options).toMatchObject({ meta: { target: 'LISTED' } });
        expect(mockUppy.tus).toMatchObject({ endpoint: `${PAGE}/uploads`, allowedMetaFields: ['filename', 'target'] });
        mockReads[`${PAGE}/attachments`] = list([file('plan', { state: 'checking' })]);
        say('upload-success', 'plan.pdf', { uploadURL: `${PAGE}/uploads/up-1` });
        expect(await screen.findByText('Checking for malware…')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('list', { name: 'Files being uploaded' })).toBeNull());
    });

    it('take none from a reader the server lets attach nothing', async () => {
        mockReads[`${PAGE}/attachments`] = list([], false);
        show(<PageAttachmentsPanel pageId="pg-1" />);
        expect(await screen.findByText('No files attached')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
    });

    it('are removed through the undo toast', async () => {
        mockReads[`${PAGE}/attachments`] = list([file('plan')]);
        show(<PageAttachmentsPanel pageId="pg-1" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Remove plan.pdf' }));
        await waitFor(() => expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull());
        expect(mockSend).not.toHaveBeenCalled();
        const undoable = mockUndo.mock.calls[0]![0];
        expect(undoable.message).toBe('Removed plan.pdf');
        await undoable.action();
        expect(mockSend).toHaveBeenCalledWith('DELETE', `${PAGE}/attachments/plan`);
    });
});

describe("a page comment's files", () => {
    it('stand under it, and are removed by the comment they are on', async () => {
        mockReads[`${PAGE}/comments`] = comments([file('drawing')]);
        show(<PageCommentsPanel pageId="pg-1" projectId={null} bridge={null} files />);
        const files = await screen.findByRole('list', { name: "Files attached to Bob's comment" });
        expect(within(files).getByRole('link', { name: 'Download drawing.pdf' })).toHaveAttribute('href', `${PAGE}/files/drawing?as=download`);
        fireEvent.click(within(files).getByRole('button', { name: 'Remove drawing.pdf' }));
        await waitFor(() => expect(screen.queryByRole('list', { name: "Files attached to Bob's comment" })).toBeNull());
        await mockUndo.mock.calls[0]![0].action();
        expect(mockSend).toHaveBeenCalledWith('DELETE', `${PAGE}/comments/c-1/attachments/drawing`);
    });

    it('are sent while it is written, and it is posted with those that finished, never before', async () => {
        mockReads[`${PAGE}/comments`] = comments(null);
        mockReads[`${PAGE}/attachments`] = list([]);
        show(<PageCommentsPanel pageId="pg-1" projectId={null} bridge={null} files />);
        fireEvent.click(await screen.findByRole('button', { name: 'Comment on the canvas' }));
        fireEvent.change(await screen.findByRole('textbox', { name: 'New comment' }), { target: { value: 'Here it is' } });
        await screen.findByRole('button', { name: 'Attach files' });
        const post = screen.getByRole('button', { name: 'Comment' });
        await waitFor(() => expect(post).toBeEnabled());
        fireEvent.change(screen.getByTestId('pm-attach-input'), { target: { files: [chosen('plan.pdf')] } });
        await screen.findByRole('progressbar', { name: 'Uploading plan.pdf' });
        expect(mockUppy.options).toMatchObject({ meta: { target: 'COMMENT' } });
        await waitFor(() => expect(post).toBeDisabled());
        say('upload-success', 'plan.pdf', { uploadURL: `http://localhost${PAGE}/uploads/up-1` });
        await waitFor(() => expect(post).toBeEnabled());
        fireEvent.click(post);
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', `${PAGE}/comments`, expect.objectContaining({ uploadIds: ['up-1'] })));
    });
});

describe("an image of the page's content (A32h)", () => {
    const api = (path: string) => `/api/t/acme${path}`;
    const image = (over: Partial<AttachmentData> = {}) => file('img', { fileName: 'a.png', preview: 'image', thumbnail: true, removable: false, ...over });
    const upload = () => uploadPageImage(api, 'pg-1', new File(['x'], 'a.png', { type: 'image/png' }));

    it("is sent to the page's uploads as one, and answers the attachment the server says it made", async () => {
        const sent = upload();
        await waitFor(() => expect(mockUppy.files.size).toBe(1));
        expect(mockUppy.options).toMatchObject({ meta: { target: 'EMBEDDED' } });
        expect(mockUppy.tus).toMatchObject({ endpoint: `${PAGE}/uploads`, allowedMetaFields: ['filename', 'target'] });
        const { onAfterResponse } = mockUppy.tus as { onAfterResponse: (req: unknown, res: { getHeader: (name: string) => string | undefined }) => void };
        onAfterResponse(null, { getHeader: () => undefined });
        onAfterResponse(null, { getHeader: (name) => (name === ATTACHMENT_ID_HEADER ? 'att_9' : undefined) });
        say('upload-success', 'a.png', {});
        await expect(sent).resolves.toBe('att_9');
        expect(mockUppy.files.size).toBe(0);
    });

    it('fails with the refusal, or when no attachment came of it', async () => {
        const refused = upload().catch((err: Error) => err.message);
        await waitFor(() => expect(mockUppy.files.size).toBe(1));
        say('upload-error', 'a.png', new Error('refused'));
        expect(await refused).toBe('refused');
        const nothing = upload().catch((err: Error) => err.message);
        await waitFor(() => expect(mockUppy.files.size).toBe(1));
        say('upload-success', 'a.png', {});
        expect(await nothing).toBe('The upload made no attachment');
    });

    it('is ready once its preview copy is made, and is waited for only while that can still come', async () => {
        const states = [undefined, image(), image({ thumbnail: false }), image({ state: 'checking', preview: null, thumbnail: false }), image({ state: 'quarantined', preview: null }), image({ state: 'unchecked', preview: null }), image({ preview: null, thumbnail: false })];
        expect(states.map(pageImageStateOf)).toEqual(['missing', 'ready', 'checking', 'checking', 'held', 'held', 'missing']);
        const answers = (embedded: AttachmentData[]) => {
            mockReads[`${PAGE}/attachments`] = { ...list([]), embedded };
        };
        answers([image({ thumbnail: false })]);
        const waiting = waitForPageImage(api, 'pg-1', 'img', { stepMs: 1 });
        await waitFor(() => expect(mockAsked.length).toBeGreaterThan(1));
        answers([image()]);
        expect(await waiting).toMatchObject({ state: 'ready', image: { id: 'img' } });
        answers([image({ state: 'checking', preview: null, thumbnail: false })]);
        expect(await waitForPageImage(api, 'pg-1', 'img', { timeoutMs: 5, stepMs: 1 })).toEqual({ state: 'checking' });
        answers([]);
        expect(await waitForPageImage(api, 'pg-1', 'img')).toEqual({ state: 'missing' });
    });
});

describe('the page', () => {
    const at1 = () => {
        mockReads[PAGE] = DETAIL;
        mockReads[`${PAGE}/attachments`] = list([file('plan')]);
        mockReads[`${PAGE}/comments`] = comments(null);
    };

    it('shows its files between its subpages and its comments where attachments are open', async () => {
        at1();
        mockReads[PAGE] = { ...DETAIL, files: true };
        show(<PageView initialDetail={{ ...DETAIL, files: true }} trees={[]} />);
        await screen.findByRole('link', { name: 'Download plan.pdf' });
        expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent).slice(-2)).toEqual(['Attachments', 'Comments']);
    });

    it('neither shows nor asks for them while attachments are closed', async () => {
        at1();
        show(<PageView initialDetail={DETAIL} trees={[]} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Comment on the whole page' }));
        await screen.findByRole('textbox', { name: 'New comment' });
        expect(screen.queryByRole('heading', { name: 'Attachments' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
        expect(mockAsked).not.toContain(`${PAGE}/attachments`);
    });
});
