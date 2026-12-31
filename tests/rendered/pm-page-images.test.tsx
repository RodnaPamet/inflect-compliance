/**
 * Images in a page's text (Islestone module A32h; Islestone's image cases of
 * `tests/rendered/pages/page-editor.test.tsx`, sub-phase 4.4c, same licensor),
 * rendered over a real Yjs document:
 *
 *   - "Image" is offered only where the server says this person may attach, in
 *     the toolbar and the slash menu;
 *   - a chosen, a dropped and a pasted image is uploaded as a file of the page, and
 *     the text holds its id alone; what is no image is refused, and a paste that
 *     carries text stays the text's;
 *   - every reader sees the preview copy with the file's name as its alternative
 *     text, or in a word why there is none.
 *
 * The upload is a stand-in (`pm-attachments.test.tsx` holds the real one).
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import * as React from 'react';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';

const mockToast = { error: jest.fn(), success: jest.fn(), info: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

let mockAnswer: unknown;
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (path: string | null) => ({ data: path?.endsWith('/attachments') ? mockAnswer : undefined, mutate: jest.fn() }) }));
jest.mock('@/lib/tenant-context-provider', () => {
    const api = (path: string) => `/api/t/acme${path}`;
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantApiUrl: () => api };
});
const mockUpload = jest.fn<Promise<string>, [unknown, string, File]>();
jest.mock('@/components/pm/work-items/data/use-uploads', () => ({
    ...jest.requireActual('@/components/pm/work-items/data/use-uploads'),
    uploadPageImage: (...args: [unknown, string, File]) => mockUpload(...args),
}));

import PageEditor from '@/components/pm/pages/editor/PageEditor';
import type { AttachmentData } from '@/lib/pm/files/attachments';

import en from '../../messages/en.json';

const copy = en.modules.pm.pages.editor;

beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    Document.prototype.elementFromPoint = () => null;
});

const image = (over: Partial<AttachmentData> = {}): AttachmentData =>
    ({ id: 'att_1', fileName: 'pump.png', byteCount: 10, contentType: 'image/png', state: 'available', preview: 'image', thumbnail: true, imageWidth: 640, imageHeight: 480, removable: false, createdAt: '2026-12-20T10:00:00.000Z', createdBy: { id: 'u-1', name: 'Ana' }, ...over }) as AttachmentData;
const answer = (embedded: AttachmentData[], attach = true) => {
    mockAnswer = { attachments: [], embedded, viewer: { attach, attachToComment: attach } };
};
const png = (name = 'pump.png', type = 'image/png') => new File(['x'], name, { type });

function mount({ editable = true, files = true, holds }: { editable?: boolean; files?: boolean; holds?: string } = {}) {
    const doc = new Y.Doc();
    if (holds) {
        const node = new Y.XmlElement('image');
        node.setAttribute('attachmentId', holds);
        doc.getXmlFragment('default').insert(0, [node]);
    }
    const provider = { awareness: new Awareness(doc) } as unknown as HocuspocusProvider;
    const view = render(<PageEditor pageId="pg-1" projectId={null} comments={{}} doc={doc} provider={provider} editable={editable} files={files} />);
    return { ...view, text: () => doc.getXmlFragment('default').toString() };
}
const box = () => screen.findByRole('textbox', { name: copy.editorAria });
const editorOf = (el: HTMLElement) => (el as unknown as { editor: import('@tiptap/react').Editor }).editor;

beforeEach(() => {
    jest.clearAllMocks();
    answer([]);
    mockUpload.mockResolvedValue('att_1');
});

describe('images in a page', () => {
    it('are offered only where the server says this person may attach', async () => {
        const offered = async (el: HTMLElement) => {
            act(() => void editorOf(el).chain().focus().insertContent('/imag').run());
            await act(async () => undefined);
            return { toolbar: screen.queryByRole('button', { name: copy.image.insert }) !== null, slash: screen.queryByRole('option', { name: copy.slash.image }) !== null };
        };
        const may = mount();
        expect(await offered(await box())).toEqual({ toolbar: true, slash: true });
        may.unmount();
        answer([], false);
        const mayNot = mount();
        expect(await offered(await box())).toEqual({ toolbar: false, slash: false });
        mayNot.unmount();
        answer([]);
        mount({ files: false });
        expect(await offered(await box())).toEqual({ toolbar: false, slash: false });
    });

    it('chosen, are uploaded one after another as files of the page, and the text holds their ids alone', async () => {
        const { container, text } = mount();
        await box();
        mockUpload.mockResolvedValueOnce('att_1').mockResolvedValueOnce('att_2');
        fireEvent.change(screen.getByTestId('pm-page-image-input'), { target: { files: [png(), png('b.webp', 'image/webp'), png('plan.pdf', 'application/pdf')] } });
        expect(mockToast.error).toHaveBeenCalledWith(copy.image.typeRefused);
        await waitFor(() => expect(text()).toContain('att_2'));
        expect(mockUpload.mock.calls.map(([, pageId, file]) => [pageId, file.name])).toEqual([['pg-1', 'pump.png'], ['pg-1', 'b.webp']]);
        expect(text().match(/<image [^>]*>/g)).toEqual(['<image attachmentId="att_1">', '<image attachmentId="att_2">']);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('dropped or pasted, are taken; a paste that carries text is the text’s, and a refusal is said', async () => {
        const { text } = mount();
        const el = await box();
        const paste = (types: string[], files: File[]) => {
            const event = createEvent.paste(el);
            Object.defineProperty(event, 'clipboardData', { value: { types, files, items: [], getData: () => '' } });
            fireEvent(el, event);
        };
        paste(['Files', 'text/plain'], [png()]);
        expect(mockUpload).not.toHaveBeenCalled();
        paste(['Files'], [png()]);
        await waitFor(() => expect(text()).toContain('att_1'));

        // jsdom lays nothing out, so the place under the pointer is given: the start of the text.
        jest.spyOn(editorOf(el).view, 'posAtCoords').mockReturnValue({ pos: 0, inside: -1 });
        const drop = (files: File[]) => {
            const event = createEvent.drop(el);
            Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files, getData: () => '' } });
            fireEvent(el, event);
        };
        mockUpload.mockResolvedValueOnce('att_2').mockResolvedValueOnce('att_3');
        drop([png('b.png'), png('c.png')]);
        await waitFor(() => expect(text()).toContain('att_3'));
        expect(text().match(/att_\d/g)).toEqual(['att_2', 'att_3', 'att_1']);

        mockUpload.mockRejectedValueOnce(new Error('network'));
        drop([png('d.png')]);
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(copy.image.uploadFailed));
    });

    it('are drawn from the page’s own route as the preview copy, named by the file, to a reader too', async () => {
        answer([image()], false);
        mount({ editable: false, holds: 'att_1' });
        const picture = await screen.findByRole('img', { name: 'pump.png' });
        expect(picture).toHaveAttribute('src', '/api/t/acme/pm/pages/pg-1/files/att_1?as=preview');
        expect(picture).toHaveAttribute('width', '640');
    });

    it.each([
        ['checking', [image({ state: 'checking', preview: null, thumbnail: false })], copy.image.checking],
        ['held', [image({ state: 'quarantined', preview: null, thumbnail: false })], copy.image.held],
        ['with no copy made yet', [image({ thumbnail: false })], copy.image.checking],
        ['unreadable', [image({ preview: null, thumbnail: false })], copy.image.missing],
        ["another page's", [], copy.image.missing],
    ])('%s, say so in words', async (_name, embedded, said) => {
        answer(embedded, false);
        const { container } = mount({ editable: false, holds: 'att_1' });
        await waitFor(() => expect(container.querySelector('[data-page-image]')).not.toBeNull());
        await waitFor(() => expect(within(container.querySelector<HTMLElement>('[data-page-image]')!).getByRole('status')).toHaveTextContent(said));
        expect(screen.queryByRole('img')).toBeNull();
    });
});
