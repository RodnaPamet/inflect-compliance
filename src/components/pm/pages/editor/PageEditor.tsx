'use client';

/**
 * A page's body, edited together (Islestone module A25; Islestone's
 * `PageEditor.tsx`, sub-phase 4.1b, same licensor, itself from this
 * repository's `RichTextEditor.tsx`; its ADR 0015 §5 and §9 and owner
 * decisions 351, 352 and 363).
 *
 * Collaboration owns the content, so the editor is never given any: its
 * extensions are the shared page schema (`./page-extensions.ts`, the one the
 * collaboration server projects with) plus Collaboration, the carets, the
 * placeholder and the slash menu. Undo is Yjs's, a person's own changes only.
 *
 * Carets and selections carry each person's name as the collaboration server
 * read it (decision 363; ADR 0005 §5): the server rewrites every awareness
 * state's user, so this browser sends none of its own.
 *
 * What the text names (A26c) is drawn as the reader may see it now
 * (`./references.tsx`): `@` lists the people, the slash menu picks an item or a
 * page. The open conversations' text is highlighted, and the panel reaches the
 * editor, through the page's comment bridge (A26d). An image (A32h,
 * `./page-images.tsx`) is chosen from the toolbar or the slash menu, dropped or
 * pasted, where the server says the person may attach to the page.
 */
import * as PopoverPrimitive from '@radix-ui/react-popover';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import Placeholder from '@tiptap/extension-placeholder';
import { EditorContent, useEditor } from '@tiptap/react';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type * as Y from 'yjs';

import { PersonPickList } from '@/components/pm/item-text/PersonPickList';
import { findPeople, PersonSuggestion, type PersonPickState } from '@/components/pm/item-text/person-suggestion';
import { memberLabel, useMembersOf } from '@/components/pm/work-items/data/use-work-config';
import { Card } from '@/components/ui/card';
import { PAGE_FRAGMENT } from '@/lib/pm/pages/schema';

import { usePageAttachments } from '../attachments/use-page-attachments';
import { bridgeOf, type CommentBridgeSlot } from '../comments/comment-bridge';
import { CommentAnchors, commentEditorHandle } from './comment-anchors';
import { EditorToolbar } from './EditorToolbar';
import { GatedCollaboration } from './gated-collaboration';
import { drawnPageExtensions } from './page-extensions';
import { PageImageIntake, PageImagesProvider, usePageImagePicker, usePageImages, type PlacePageImages } from './page-images';
import { ReferenceProvider } from './references';
import { SlashMenu, slashOptionId, type ReferenceKind, type SlashMenuState } from './slash-menu';
import './page-text.css';

const ReferenceDialog = dynamic(() => import('./ReferenceDialog'), { ssr: false });

export interface PageEditorProps {
    pageId: string;
    /** The page's project, whose people the text may name; null: the workspace's page. */
    projectId: string | null;
    doc: Y.Doc;
    provider: HocuspocusProvider;
    /** The server's answer: a `read` connection is shown, never edited. */
    editable: boolean;
    /** Where the page's comments panel meets the editor (A26d). */
    comments: CommentBridgeSlot;
    /** The deployment opened attachments: the text may take images (A32h). */
    files?: boolean;
}

/** Another person's caret: the line in their colour, and their name on the page's own surface so it reads in both themes. */
function drawCaret(user: Record<string, unknown>): HTMLElement {
    const caret = document.createElement('span');
    caret.classList.add('pm-page-caret');
    const label = document.createElement('span');
    label.classList.add('pm-page-caret-label');
    if (typeof user.color === 'string') {
        caret.style.borderColor = user.color;
        label.style.borderColor = user.color;
    }
    label.textContent = typeof user.name === 'string' ? user.name : '';
    caret.append(label);
    return caret;
}

export default function PageEditor({ pageId, projectId, doc, provider, editable, comments, files = false }: PageEditorProps) {
    const t = useTranslations('modules.pm.pages.editor');
    const listId = useId();
    const peopleListId = useId();
    const [slash, setSlash] = useState<SlashMenuState | null>(null);
    const [pick, setPick] = useState<PersonPickState | null>(null);
    const [picking, setPicking] = useState<ReferenceKind | null>(null);
    // Read when a person types `@`; the extensions are built once per document.
    const { members } = useMembersOf(projectId, editable);
    const people = useRef<Array<{ id: string; label: string }>>([]);
    useEffect(() => {
        people.current = members.flatMap((m) => {
            const label = memberLabel(m);
            return label ? [{ id: m.id, label }] : [];
        });
    }, [members]);
    const mayAttach = usePageAttachments(files && editable ? pageId : null).data?.viewer.attach === true;
    const placeImages = usePageImages(pageId, editable && mayAttach);
    // Read when a file arrives or the slash menu opens, as the people are.
    const images = useRef<{ place: PlacePageImages | null; open: () => void }>({ place: null, open: () => undefined });
    const anchor = useMemo(() => ({ current: slash && { getBoundingClientRect: slash.at } }), [slash]);

    const extensions = useMemo(
        () => [
            ...drawnPageExtensions(),
            GatedCollaboration.configure({ document: doc, field: PAGE_FRAGMENT }),
            CollaborationCaret.configure({ provider, user: {}, render: drawCaret }),
            Placeholder.configure({ placeholder: t('placeholder') }),
            CommentAnchors.configure({ bridge: bridgeOf(comments) }),
            // eslint-disable-next-line react-hooks/refs
            SlashMenu.configure({ listId, labelOf: (id) => t(`slash.${id}`), onReference: setPicking, onState: setSlash, images: () => (images.current.place ? images.current.open : null) }),
            // eslint-disable-next-line react-hooks/refs
            PageImageIntake.configure({ place: () => images.current.place }),
            // eslint-disable-next-line react-hooks/refs
            PersonSuggestion.configure({ listId: peopleListId, find: (query) => findPeople(people.current, query), onState: setPick }),
        ],
        // The document and its provider identify the editor; the copy does not change while it is open.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [doc, provider],
    );

    const editor = useEditor(
        {
            extensions,
            editable,
            immediatelyRender: false,
            editorProps: {
                attributes: { class: 'pm-page-text', role: 'textbox', 'aria-multiline': 'true', 'aria-label': t('editorAria') },
            },
        },
        [extensions],
    );

    useEffect(() => {
        if (!editor) return undefined;
        const bridge = bridgeOf(comments);
        bridge.setEditor(commentEditorHandle(editor));
        return () => bridge.setEditor(null);
    }, [comments, editor]);

    const picker = usePageImagePicker(editor, placeImages);
    useEffect(() => {
        images.current = { place: placeImages, open: picker.open };
    });

    useEffect(() => {
        if (editor && editor.isEditable !== editable) editor.setEditable(editable);
    }, [editor, editable]);

    return (
        <Card elevation="inset" density="none" data-testid="pm-page-editor" data-editable={editable ? 'true' : 'false'}>
            {editor && editable && <EditorToolbar editor={editor} onImage={placeImages ? picker.open : undefined} />}
            {picker.input}
            <ReferenceProvider editor={editor} pageId={pageId}>
                <PageImagesProvider editor={editor} pageId={pageId}>
                    <EditorContent editor={editor} />
                </PageImagesProvider>
            </ReferenceProvider>
            <PersonPickList listId={peopleListId} pick={pick} />
            {editor && picking && <ReferenceDialog editor={editor} kind={picking} onClose={() => setPicking(null)} />}
            {slash && (
                // A layer of its own, so Escape closes this list and not what is around it.
                <PopoverPrimitive.Root open onOpenChange={() => slash.close()}>
                    <PopoverPrimitive.Anchor virtualRef={anchor} />
                    <PopoverPrimitive.Content
                        asChild
                        align="start"
                        sideOffset={4}
                        collisionPadding={8}
                        // The caret stays in the text, which is outside this layer.
                        onOpenAutoFocus={(e) => e.preventDefault()}
                        onCloseAutoFocus={(e) => e.preventDefault()}
                        onFocusOutside={(e) => e.preventDefault()}
                    >
                        <ul id={listId} role="listbox" aria-label={t('slash.label')} className="surface-popup-texture z-50 max-h-72 w-60 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg p-1 text-sm">
                            {slash.items.map((item, i) => (
                                <li
                                    key={item.id}
                                    id={slashOptionId(listId, i)}
                                    role="option"
                                    aria-selected={i === slash.selected}
                                    className={`cursor-pointer truncate rounded px-2 py-1 pointer-coarse:py-3 ${i === slash.selected ? 'bg-bg-muted text-content-emphasis' : 'text-content-default'}`}
                                    // Before the text box loses the caret.
                                    onMouseDown={(e) => {
                                        e.preventDefault();
                                        slash.choose(i);
                                    }}
                                >
                                    {t(`slash.${item.id}`)}
                                </li>
                            ))}
                        </ul>
                    </PopoverPrimitive.Content>
                </PopoverPrimitive.Root>
            )}
        </Card>
    );
}
