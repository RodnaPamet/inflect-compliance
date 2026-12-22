/**
 * The page schema with what draws it in a browser (Islestone module A25):
 * the shared extensions (`src/lib/pm/pages/schema.ts`) and the table of
 * contents' view. The live editor adds what binds and what types to it
 * (`PageEditor.tsx`); a stored page is shown with this list alone
 * (`StoredPageText.tsx`), so the two can never draw a page differently.
 */
import { ReactNodeViewRenderer, type Extensions } from '@tiptap/react';

import { pageSchemaExtensions, TableOfContentsBlock } from '@/lib/pm/pages/schema';

import { TableOfContentsView } from './TableOfContentsView';

export function drawnPageExtensions(): Extensions {
    return pageSchemaExtensions().map((ext) => (ext.name === TableOfContentsBlock.name ? TableOfContentsBlock.extend({ addNodeView: () => ReactNodeViewRenderer(TableOfContentsView) }) : ext));
}
