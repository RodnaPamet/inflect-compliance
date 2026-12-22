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
 * Mentions, item chips and embeds, links to pages, "Create work item" and the
 * comment anchors come with A26, images with A32.
 */
import * as PopoverPrimitive from '@radix-ui/react-popover';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import Placeholder from '@tiptap/extension-placeholder';
import { EditorContent, useEditor } from '@tiptap/react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useMemo, useState } from 'react';
import type * as Y from 'yjs';

import { Card } from '@/components/ui/card';
import { PAGE_FRAGMENT } from '@/lib/pm/pages/schema';

import { EditorToolbar } from './EditorToolbar';
import { GatedCollaboration } from './gated-collaboration';
import { drawnPageExtensions } from './page-extensions';
import { SlashMenu, slashOptionId, type SlashMenuState } from './slash-menu';
import './page-text.css';

export interface PageEditorProps {
    doc: Y.Doc;
    provider: HocuspocusProvider;
    /** The server's answer: a `read` connection is shown, never edited. */
    editable: boolean;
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

export default function PageEditor({ doc, provider, editable }: PageEditorProps) {
    const t = useTranslations('modules.pm.pages.editor');
    const listId = useId();
    const [slash, setSlash] = useState<SlashMenuState | null>(null);
    const anchor = useMemo(() => ({ current: slash && { getBoundingClientRect: slash.at } }), [slash]);

    const extensions = useMemo(
        () => [
            ...drawnPageExtensions(),
            GatedCollaboration.configure({ document: doc, field: PAGE_FRAGMENT }),
            CollaborationCaret.configure({ provider, user: {}, render: drawCaret }),
            Placeholder.configure({ placeholder: t('placeholder') }),
            SlashMenu.configure({ listId, labelOf: (id) => t(`slash.${id}`), onState: setSlash }),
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
        if (editor && editor.isEditable !== editable) editor.setEditable(editable);
    }, [editor, editable]);

    return (
        <Card elevation="inset" density="none" data-testid="pm-page-editor" data-editable={editable ? 'true' : 'false'}>
            {editor && editable && <EditorToolbar editor={editor} />}
            <EditorContent editor={editor} />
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
