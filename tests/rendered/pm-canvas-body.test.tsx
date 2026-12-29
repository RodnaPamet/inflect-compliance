/**
 * A PM canvas's body and its connection (Islestone module A29b; the 4.2a and
 * 4.2b cases of Islestone's `tests/rendered/pages.test.tsx`, same licensor),
 * over a connection a test drives:
 *
 *   1. Connected with `write` on a wide screen: the editor, editable, with
 *      nothing to say; no axe violations.
 *   2. A small screen and a reader have it read-only and are told.
 *   3. Nothing is drawn before the first sync; where the server cannot be
 *      reached the canvas's text as last stored is.
 *   4. A full canvas, a refused paste, a newer version and a lost right are
 *      each said, as a warning.
 *   5. An editor that fails leaves the live document's words to read.
 */
import { act, render, screen } from '@testing-library/react';
import { axe } from 'jest-axe';
import * as React from 'react';
import * as Y from 'yjs';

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

import type { PageCollaboration } from '@/components/pm/pages/editor/use-page-collaboration';
let mockLive: PageCollaboration;
jest.mock('@/components/pm/pages/editor/use-page-collaboration', () => ({
    ...jest.requireActual<object>('@/components/pm/pages/editor/use-page-collaboration'),
    usePageCollaboration: () => mockLive,
}));
// The editor itself is `pm-canvas-editor.test.tsx`.
let mockEditorFails = false;
let mockReport: ((status: CanvasBindingStatus) => void) | null = null;
jest.mock('@/components/pm/canvas/CanvasEditor', () => ({
    __esModule: true,
    default: (props: { editable: boolean; variant: string; takesImages?: boolean; onStatus: (status: CanvasBindingStatus) => void }) => {
        if (mockEditorFails) throw new Error('no editor');
        mockReport = props.onStatus;
        return <div data-testid="canvas-editor" data-editable={String(props.editable)} data-variant={props.variant} data-images={String(props.takesImages === true)} />;
    },
}));
/** What the canvas's files answer; asked only with an id. */
const mockFiles = jest.fn<unknown, [string | null]>();
jest.mock('@/components/pm/pages/attachments/use-page-attachments', () => ({ usePageAttachments: (pageId: string | null) => ({ data: pageId === null ? undefined : mockFiles(pageId) }) }));
jest.mock('@/components/pm/pages/editor/StoredPageText', () => ({ __esModule: true, default: ({ pageId }: { pageId: string }) => <div data-testid="stored" data-page={pageId} /> }));
jest.mock('@/lib/tenant-context-provider', () => ({ ...jest.requireActual('@/lib/tenant-context-provider'), useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }) }));

import { CanvasBody } from '@/components/pm/canvas/CanvasBody';
import { CANVAS_RECORDS_MAP } from '@/lib/pm/canvas/schema';
import type { CanvasBindingStatus } from '@/lib/pm/canvas/yjs-binding';

import en from '../../messages/en.json';
import { GEO, NOTE, PAGE } from '../fixtures/pm-canvas/records';

const copy = en.modules.pm.pages.canvas;

const docWith = (records: ReadonlyArray<{ id: string }>) => {
    const doc = new Y.Doc();
    for (const record of records) doc.getMap(CANVAS_RECORDS_MAP).set(record.id, record);
    return doc;
};
const live = (over: Partial<PageCollaboration> = {}): PageCollaboration => ({
    doc: docWith([PAGE, GEO, NOTE]),
    // The stand-in editor never uses it: an object says that one is open.
    provider: {} as PageCollaboration['provider'],
    status: 'connected',
    access: 'write',
    ready: true,
    full: null,
    ...over,
});

const originalMatchMedia = window.matchMedia;
/** The one query asked is "below `md`". */
const setSmall = (small: boolean) => {
    window.matchMedia = ((media: string) => ({ matches: small, media, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as unknown as typeof window.matchMedia;
};
beforeEach(() => {
    mockLive = live();
    mockEditorFails = false;
    mockReport = null;
    mockFiles.mockReset().mockReturnValue({ viewer: { attach: true } });
    setSmall(false);
});
afterEach(() => {
    window.matchMedia = originalMatchMedia;
});

async function show(files = false) {
    const view = render(<CanvasBody pageId="pg-8" canvasKind="WHITEBOARD" files={files} />);
    await act(async () => undefined);
    return view;
}

describe("a canvas's body", () => {
    it('is the editor, editable, with nothing to say, when the server grants it on a wide screen', async () => {
        const { container } = await show();
        const editor = await screen.findByTestId('canvas-editor');
        expect(editor).toHaveAttribute('data-editable', 'true');
        expect(editor).toHaveAttribute('data-variant', 'editor');
        expect(screen.getByRole('region', { name: copy.label })).toContainElement(editor);
        expect(screen.queryByRole('status')).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it("takes images where the canvas's files say this person may attach, and asks for none otherwise (A32h)", async () => {
        const taken = async (files: boolean) => {
            const { unmount } = await show(files);
            const images = (await screen.findByTestId('canvas-editor')).getAttribute('data-images');
            unmount();
            return images;
        };
        expect(await taken(false)).toBe('false');
        expect(mockFiles).not.toHaveBeenCalled();
        expect(await taken(true)).toBe('true');
        mockFiles.mockReturnValue({ viewer: { attach: false } });
        expect(await taken(true)).toBe('false');
        mockFiles.mockClear();
        mockLive = live({ access: 'read' });
        expect(await taken(true)).toBe('false');
        expect(mockFiles).not.toHaveBeenCalled();
    });

    it('is a read-only preview on a small screen, saying how to edit', async () => {
        setSmall(true);
        await show();
        const editor = await screen.findByTestId('canvas-editor');
        expect(editor).toHaveAttribute('data-editable', 'false');
        expect(editor).toHaveAttribute('data-variant', 'preview');
        expect(screen.getByRole('status')).toHaveTextContent(copy.smallScreen);
    });

    it('is read-only for a reader, and while it reconnects', async () => {
        mockLive = live({ access: 'read' });
        const { unmount } = await show();
        expect(await screen.findByTestId('canvas-editor')).toHaveAttribute('data-editable', 'false');
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.readOnly);
        unmount();
        mockLive = live({ status: 'connecting' });
        await show();
        expect(await screen.findByTestId('canvas-editor')).toHaveAttribute('data-editable', 'false');
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.reconnecting);
    });

    it('keeps the editor open for writing while offline, and says the changes are kept', async () => {
        mockLive = live({ status: 'offline' });
        await show();
        expect(await screen.findByTestId('canvas-editor')).toHaveAttribute('data-editable', 'true');
        expect(screen.getByText(copy.status.offline)).toBeInTheDocument();
    });

    it('draws nothing before the first sync, then what was last stored when the server cannot be reached', async () => {
        mockLive = live({ status: 'connecting', ready: false });
        const { unmount } = await show();
        expect(screen.queryByTestId('canvas-editor')).toBeNull();
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.connecting);
        unmount();
        mockLive = live({ status: 'unavailable', ready: false, access: null, doc: null, provider: null });
        await show();
        expect(await screen.findByTestId('stored')).toHaveAttribute('data-page', 'pg-8');
        expect(screen.getByText(copy.status.unavailable)).toBeInTheDocument();
        expect(screen.queryByTestId('canvas-editor')).toBeNull();
    });

    it('is its last stored text, saying where the drawing is, while the workspace may only read the module', async () => {
        mockLive = live({ status: 'moduleReadOnly', ready: false, access: 'read', doc: null, provider: null });
        await show();
        expect(await screen.findByTestId('stored')).toHaveAttribute('data-page', 'pg-8');
        expect(screen.getByRole('status')).toHaveTextContent(copy.status.moduleReadOnly);
        expect(screen.queryByText(copy.status.forbidden)).toBeNull();
    });

    it('shows no canvas once the server refuses the person', async () => {
        mockLive = live({ status: 'forbidden', provider: null });
        await show();
        expect(screen.queryByRole('region', { name: copy.label })).toBeNull();
        expect(screen.getByText(copy.status.forbidden)).toBeInTheDocument();
    });

    it('names the cap the server stopped at and says that later changes are not saved', async () => {
        mockLive = live({ status: 'tooLarge', full: { cap: 'shapes', count: 2_001, limit: 2_000 } });
        await show();
        expect(await screen.findByTestId('canvas-editor')).toHaveAttribute('data-editable', 'false');
        const said = screen.getByText(/^This canvas is full/);
        expect(said).toHaveTextContent(copy.status.stopped);
        expect(screen.queryByText(copy.status.tooLarge)).toBeNull();
        // Work items have a cap of their own, named as such (A30a).
        await act(async () => mockReport!({ mode: 'editing', refused: 0, full: { cap: 'workItemShapes', count: 501, limit: 500 } }));
        expect(screen.getByText(/^This canvas is full: .* work items, and a canvas holds/)).toBeInTheDocument();
    });

    it('says what the canvas did not take, and when a newer version saved it', async () => {
        await show();
        await screen.findByTestId('canvas-editor');
        await act(async () => mockReport!({ mode: 'editing', refused: 2, full: null }));
        expect(screen.getByText(/not kept: a canvas does not take that content/)).toBeInTheDocument();
        await act(async () => mockReport!({ mode: 'otherVersion', refused: 0, full: null }));
        expect(screen.getByText(copy.status.otherVersion)).toBeInTheDocument();
        expect(screen.queryByText(/not kept/)).toBeNull();
    });

    it("an editor that fails leaves the canvas's words to read", async () => {
        const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        mockEditorFails = true;
        await show();
        expect(await screen.findByText(copy.failedToLoad)).toBeInTheDocument();
        const words = await screen.findAllByRole('listitem');
        expect(words.map((el) => el.textContent)).toEqual(['A sticky', 'Box']);
        quiet.mockRestore();
    });
});
