/**
 * The module's pages as the in-product assistant reads them for a person
 * (Islestone module 6.4e): finding one, and the text of one.
 *
 *   - **The text is the export's** (`page-export.ts`, A27c): the stored
 *     content with its headings, lists and tables, a canvas as its shapes' texts,
 *     everything it names resolved for this reader at this moment ("No access"
 *     for the rest). Only the words stand as they were written, with no escapes
 *     (`pageToReadingText`): an escaped secret or order passes the guard. It
 *     is not recorded as an export, because nobody is handed a copy of the
 *     page; the tool call is in the audit trail as every one is.
 *   - **References carry no address.** The assistant is not told to write
 *     addresses, and a key or a title is what an answer calls a record. The
 *     items and pages named are listed beside the text with their ids, which is
 *     what lets an answer link them (`assistant-records.ts`).
 *   - **In pieces.** The assistant takes 24,000 bytes of one result
 *     (`tool-loop.ts`) and cuts the rest off, the mark that says whose words
 *     these are with it. A long page is therefore given a piece at a time, cut
 *     between lines, each saying where the next begins.
 */
import { EMPTY_PAGE_CONTENT_JSON } from '@/app-layer/domain/pm/page-version';
import { assertCanReadPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import type { RequestContext } from '@/app-layer/types';
import { badRequest } from '@/lib/errors/types';
import { storedDocumentOf } from '@/lib/pm/canvas/text-document';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { pageToReadingText, referenceIdsOf, type PageJsonNode, type PageReferenceResolver } from '@/lib/pm/pages/markdown';

import { loadReadablePage } from './page';
import { pageTextLabels, resolvePageReferences } from './page-references';
import { searchPages } from './page-search';

/** One answer about a page, as the funnel writes it, stays under this; the mark it adds takes the rest of the 24,000. */
export const PAGE_ANSWER_BYTES = 22_000;
/** The items, and the pages, named in a page that are listed with their ids. */
export const PAGE_MENTIONS = 30;
/** As much of a listed page's title as is given: thirty long ones would leave the text no room. */
const LISTED_TITLE = 80;

const MORE_TEXT = 'Only a part of the page is here. The rest begins at next.';

/** As `runReadTool` writes a result. */
const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value, null, 2));
/** What one line adds inside a JSON string, its line break included. */
const bytesInText = (text: string): number => Buffer.byteLength(JSON.stringify(text)) - 2;

/** The longest start of `text` that fits, cut after a line where one ends in it, and never inside a character. */
export function pieceOf(text: string, budget: number): string {
    if (bytesInText(text) <= budget) return text;
    let low = 0;
    let high = text.length;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (bytesInText(text.slice(0, middle)) <= budget) low = middle;
        else high = middle - 1;
    }
    const line = text.lastIndexOf('\n', low - 1) + 1;
    if (line > 0) return text.slice(0, line);
    return text.slice(0, /[\uD800-\uDBFF]/.test(text.charAt(low - 1)) ? low - 1 : low);
}

/** The references without their addresses. */
const unlinked = (refs: PageReferenceResolver): PageReferenceResolver => ({
    item: (id) => {
        const item = refs.item(id);
        return item && { key: item.key, href: null };
    },
    page: (id) => {
        const page = refs.page(id);
        return page && { title: page.title, href: null };
    },
    person: (id) => refs.person(id),
});

/** The text of one page the person may read, from the character `from` on. */
export async function readPageText(ctx: RequestContext, pageId: string, from = 0) {
    await assertCanReadPages(ctx, pageId);
    const labels = await pageTextLabels('en');
    const read = await runInPmReadContext(ctx, async (db) => {
        const { page, scope } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
        const stored = await PageContentRepository.readProjection(db, ctx, page.id);
        const doc = (storedDocumentOf(page.kind, stored?.contentJson ?? null) ?? JSON.parse(EMPTY_PAGE_CONTENT_JSON)) as PageJsonNode;
        return { page, scope, doc, refs: unlinked(await resolvePageReferences(db, ctx, doc)) };
    });
    const { page, scope, doc, refs } = read;
    const text = pageToReadingText(doc, refs, labels);
    if (from > 0 && from >= text.length) throw badRequest('This page has no text from there on.', { reason: 'PAGE_TEXT_END', length: text.length });

    const ids = referenceIdsOf(doc);
    const named = {
        workItems: ids.workItems.flatMap((id) => {
            const item = refs.item(id);
            return item ? [{ id, key: item.key }] : [];
        }),
        pages: ids.pages.flatMap((id) => {
            const linked = refs.page(id);
            return linked ? [{ id, title: [...linked.title].slice(0, LISTED_TITLE).join('') }] : [];
        }),
    };
    const notListed = Math.max(0, named.workItems.length - PAGE_MENTIONS) + Math.max(0, named.pages.length - PAGE_MENTIONS);
    const answer = {
        page: {
            id: page.id,
            title: page.title,
            kind: page.kind === 'CANVAS' ? 'canvas' : 'page',
            project: scope.kind === 'project' ? { key: scope.keyPrefix, name: scope.name, archived: scope.archived } : null,
            textChangedAt: page.contentUpdatedAt?.toISOString() ?? null,
        },
        named: {
            workItems: named.workItems.slice(0, PAGE_MENTIONS),
            pages: named.pages.slice(0, PAGE_MENTIONS),
            ...(notListed > 0 ? { note: `${notListed} more are named in the text and not listed here.` } : {}),
        },
    };
    // The longest this part can be, so that what is measured is what is sent.
    const about = { format: 'markdown', from, to: text.length, length: text.length, next: text.length, note: MORE_TEXT };
    const body = pieceOf(text.slice(from), PAGE_ANSWER_BYTES - bytesOf({ ...answer, text: { ...about, body: '' } }));
    const to = from + body.length;
    return {
        ...answer,
        text: {
            format: 'markdown',
            ...(text === '' ? { none: 'This page has no text.' } : { from, to, length: text.length }),
            ...(to < text.length ? { next: to, note: MORE_TEXT } : {}),
            body,
        },
    };
}

/** The pages the person may see that hold these words, the best first. */
export async function findPages(ctx: RequestContext, query: string, limit?: number) {
    const { hits, meta } = await searchPages(ctx, query, { perTypeLimit: limit });
    return {
        pages: hits.map((h) => ({ id: h.id, title: h.title, foundIn: h.matchedIn, ...(h.snippet ? { excerpt: h.snippet } : {}) })),
        ...(meta.truncated || meta.contentMatchesBounded ? { note: 'More pages match than are listed.' } : {}),
        about: 'The pages of archived projects are not searched. An excerpt is a few words, not the text; one found in a comment is of a comment, which pm_get_page does not give.',
    };
}
