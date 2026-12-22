'use client';

/**
 * A page's validated document, drawn read-only by the page schema's own
 * extensions (Islestone module A27b; the module's own, first part of A25's
 * `StoredPageText`): a link or a node the schema refuses is refused here too,
 * and each reference is read for the reader as it is now. The stored page, a
 * version and the print view all draw with it; where Islestone inserted HTML
 * its server wrote, no HTML is inserted here.
 *
 * It loads Tiptap, so a page's view loads it with `next/dynamic`.
 */
import { EditorContent, useEditor } from '@tiptap/react';
import { useMemo } from 'react';

import { drawnPageExtensions } from './page-extensions';
import { ReferenceProvider } from './references';
import './page-text.css';

export default function DrawnPage({ pageId, content, label, openToggles = false }: { pageId: string; content: Record<string, unknown>; label: string; openToggles?: boolean }) {
    const extensions = useMemo(() => drawnPageExtensions({ openToggles }), [openToggles]);
    const editor = useEditor(
        {
            extensions,
            content,
            editable: false,
            immediatelyRender: false,
            editorProps: { attributes: { class: 'pm-page-text', role: 'document', 'aria-label': label } },
        },
        // Another content, or another name for it, is another drawing.
        [content, label],
    );
    return (
        <ReferenceProvider editor={editor} pageId={pageId}>
            <EditorContent editor={editor} />
        </ReferenceProvider>
    );
}
