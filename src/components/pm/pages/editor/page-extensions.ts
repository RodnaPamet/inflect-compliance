/**
 * The page schema with what draws it in a browser (Islestone module A25):
 * the shared extensions (`src/lib/pm/pages/schema.ts`), the table of contents'
 * view, the references' (A26c, `./references.tsx`) and the images' (A32h,
 * `./page-images.tsx`). The live editor adds what binds and what types to it
 * (`PageEditor.tsx`); a stored page is shown with this list alone
 * (`DrawnPage.tsx`), so the two can never draw a page differently.
 */
import { Node, ReactNodeViewRenderer, type Extensions, type ReactNodeViewProps } from '@tiptap/react';
import type { ComponentType } from 'react';

import { PAGE_IMAGE, pageSchemaExtensions, TableOfContentsBlock, type ReferenceNode } from '@/lib/pm/pages/schema';

import { PageImageView } from './page-images';
import { PageLinkView, PersonMentionView, WorkItemEmbedView, WorkItemMentionView } from './references';
import { TableOfContentsView } from './TableOfContentsView';

const REFERENCE_VIEWS: Readonly<Record<ReferenceNode, ComponentType<ReactNodeViewProps>>> = {
    personMention: PersonMentionView,
    workItemMention: WorkItemMentionView,
    workItemEmbed: WorkItemEmbedView,
    pageLink: PageLinkView,
};
const VIEWS = new Map<string, ComponentType<ReactNodeViewProps>>([[TableOfContentsBlock.name, TableOfContentsView], [PAGE_IMAGE, PageImageView], ...Object.entries(REFERENCE_VIEWS)]);

/** `openToggles`: every toggle stands open, as paper has no button to open one (the print view, A27c). */
export function drawnPageExtensions({ openToggles = false }: { openToggles?: boolean } = {}): Extensions {
    return pageSchemaExtensions().map((ext) => {
        if (openToggles && ext.name === 'details' && ext instanceof Node) {
            return ext.extend({ addAttributes: () => ({ open: { default: true, rendered: false } }) }).configure({ openWithoutDelay: true });
        }
        const View = VIEWS.get(ext.name);
        return View && ext instanceof Node ? ext.extend({ addNodeView: () => ReactNodeViewRenderer(View) }) : ext;
    });
}
