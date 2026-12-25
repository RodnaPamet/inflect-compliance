'use client';

/**
 * Images in a page's text (Islestone module A32h; Islestone's `page-images.tsx`,
 * sub-phase 4.4c, same licensor; its owner decision 457).
 *
 * An image node holds a file's id and nothing else (`PageImage` in
 * `src/lib/pm/pages/schema.ts`). This file is what a browser adds to it:
 *
 *   - `PageImageView` draws it from the page's own route, always the preview copy,
 *     and says "Checking…", held or not available until then. Its alternative text
 *     is the file's name. `PageImagesProvider` reads the page's files once for all
 *     of them, and only where the text holds an image.
 *   - `usePageImages` uploads chosen, dropped or pasted images as files of the page
 *     and puts a node where each belongs, once its last byte arrived.
 *   - `PageImageIntake` takes the drop and the paste. Islestone uses Tiptap's
 *     file handler; as for the slash menu, it is written here on ProseMirror's own
 *     hooks, so no package is added.
 *
 * Offered only where the server said the reader may attach to the page.
 */
import { Extension, NodeViewWrapper, type Editor, type NodeViewProps } from '@tiptap/react';
import { Plugin } from '@tiptap/pm/state';
import { useTranslations } from 'next-intl';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { refusalOf, uploadPageImage } from '@/components/pm/work-items/data/use-uploads';
import { useToast } from '@/components/ui/hooks';
import { fileReadPath, IMAGE_CONTENT_TYPES, pageFilesPath, type AttachmentData } from '@/lib/pm/files/attachments';
import { PAGE_IMAGE } from '@/lib/pm/pages/schema';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { pageImageStateOf, usePageAttachments, type PageImageState } from '../attachments/use-page-attachments';

interface PageImages {
    /** The page's images by id; `null` until the read answers. */
    files: ReadonlyMap<string, AttachmentData> | null;
    urlOf: (attachmentId: string) => string;
}
const PageImagesContext = createContext<PageImages>({ files: null, urlOf: () => '' });

/** Whether the document holds an image now, asked again when it changes. */
function useHoldsImages(editor: Editor | null): boolean {
    const [holds, setHolds] = useState(false);
    useEffect(() => {
        if (!editor) return undefined;
        const read = () => {
            let found = false;
            editor.state.doc.descendants((node) => {
                found ||= node.type.name === PAGE_IMAGE;
                return !found;
            });
            setHolds(found);
        };
        read();
        editor.on('update', read);
        editor.on('create', read);
        return () => {
            editor.off('update', read);
            editor.off('create', read);
        };
    }, [editor]);
    return holds;
}

/** The page's files for every image drawn below. */
export function PageImagesProvider({ editor, pageId, children }: { editor: Editor | null; pageId: string; children: ReactNode }) {
    const apiUrl = useTenantApiUrl();
    const { data, error } = usePageAttachments(useHoldsImages(editor) ? pageId : null);
    const value = useMemo<PageImages>(
        () => ({
            // A read that failed, or a deployment that closed its files, shows no image rather than a wait without an end.
            files: data ? new Map(data.embedded.map((a) => [a.id, a])) : error ? new Map() : null,
            urlOf: (id) => apiUrl(fileReadPath(id, 'preview', pageFilesPath(pageId))),
        }),
        [apiUrl, data, error, pageId],
    );
    return <PageImagesContext.Provider value={value}>{children}</PageImagesContext.Provider>;
}

export function PageImageView({ node, selected }: NodeViewProps) {
    const t = useTranslations('modules.pm.pages.editor.image');
    const { files, urlOf } = useContext(PageImagesContext);
    const id = typeof node.attrs.attachmentId === 'string' ? node.attrs.attachmentId : '';
    const file = files?.get(id);
    const state: PageImageState = files === null ? 'loading' : pageImageStateOf(file);
    return (
        <NodeViewWrapper as="figure" data-page-image="" data-attachment-id={id} data-selected={selected ? 'true' : undefined} contentEditable={false}>
            {state === 'ready' && file ? (
                // eslint-disable-next-line @next/next/no-img-element -- a same-origin stream behind the session: next/image's optimiser would fetch it without one
                <img src={urlOf(id)} alt={file.fileName} width={file.imageWidth ?? undefined} height={file.imageHeight ?? undefined} loading="lazy" draggable={false} />
            ) : (
                <span role="status" className="pm-page-image-note" data-state={state}>
                    {t(state === 'loading' ? 'checking' : state)}
                </span>
            )}
        </NodeViewWrapper>
    );
}

const TAKEN: ReadonlySet<string> = new Set(IMAGE_CONTENT_TYPES);

/** Where the image of this file ends in the text; `null` when the text does not hold it. */
function endOfImage(editor: Editor, attachmentId: string): number | null {
    let end: number | null = null;
    editor.state.doc.descendants((node, pos) => {
        if (node.type.name === PAGE_IMAGE && node.attrs.attachmentId === attachmentId) end = pos + node.nodeSize;
        return end === null;
    });
    return end;
}

/** Puts images on the page: at `pos`, or where the caret is. */
export type PlacePageImages = (editor: Editor, files: readonly File[], pos?: number) => void;

/** Uploads images into the page and puts each where asked; `null` where the reader may not. */
export function usePageImages(pageId: string, mayAttach: boolean): PlacePageImages | null {
    const t = useTranslations('modules.pm.pages.editor.image');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    return useMemo(() => {
        if (!mayAttach) return null;
        const refusal = (err: unknown) => {
            const refused = refusalOf(err);
            return refused?.message ?? (refused?.status === 413 ? t('tooLarge') : t('uploadFailed'));
        };
        return (editor, files, pos) => {
            const images = files.filter((f) => TAKEN.has(f.type));
            if (images.length < files.length) toast.error(t('typeRefused'));
            if (images.length === 0) return;
            toast.info(t('uploading', { count: images.length }));
            void (async () => {
                let last: string | null = null;
                for (const file of images) {
                    try {
                        const attachmentId: string = await uploadPageImage(apiUrl, pageId, file);
                        if (editor.isDestroyed) return;
                        // Each after the one before it, so they stand in the order they were chosen; the first where it
                        // was dropped (the text may have become shorter since) or at the caret, never in place of a selection.
                        const { doc, selection } = editor.state;
                        const at = (last === null ? null : endOfImage(editor, last)) ?? (pos === undefined ? selection.to : Math.min(pos, doc.content.size));
                        editor.commands.insertContentAt(at, { type: PAGE_IMAGE, attrs: { attachmentId } });
                        last = attachmentId;
                    } catch (err) {
                        toast.error(refusal(err));
                    }
                }
            })();
        };
    }, [apiUrl, mayAttach, pageId, t, toast]);
}

/** Dropped and pasted image files. `place` is read when a file arrives; a paste that carries text too is the text's. */
export const PageImageIntake = Extension.create<{ place: () => PlacePageImages | null }>({
    name: 'pmPageImageIntake',

    addOptions() {
        return { place: () => null };
    },

    addProseMirrorPlugins() {
        const { place } = this.options;
        const editor: Editor = this.editor;
        const take = (files: FileList | undefined, pos?: number): boolean => {
            const put = editor.isEditable ? place() : null;
            if (!put || !files || files.length === 0) return false;
            put(editor, Array.from(files), pos);
            return true;
        };
        return [
            new Plugin({
                props: {
                    handlePaste: (_view, event) => !event.clipboardData?.types.includes('text/plain') && take(event.clipboardData?.files),
                    handleDrop: (view, event, _slice, moved) => !moved && take(event.dataTransfer?.files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos),
                },
            }),
        ];
    },
});

/** "Image": a hidden file input, rendered once by the editor, and what opens it. */
export function usePageImagePicker(editor: Editor | null, place: PlacePageImages | null) {
    const input = useRef<HTMLInputElement>(null);
    return {
        open: () => input.current?.click(),
        input: place && editor && (
            // "Image" in the toolbar and the slash menu is the control; the input only opens the dialog.
            <input
                ref={input}
                type="file"
                multiple
                accept={IMAGE_CONTENT_TYPES.join(',')}
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                data-testid="pm-page-image-input"
                onChange={(e) => {
                    const chosen = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    if (chosen.length > 0) place(editor, chosen);
                }}
            />
        ),
    };
}
