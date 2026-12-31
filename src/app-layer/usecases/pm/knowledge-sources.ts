/**
 * What the PM module offers to the Platform's knowledge store (Islestone module
 * 6.5b1): work items, pages and the comments on each. Four sources, because
 * items and pages are read with different keys, and because a comment on its
 * own is a passage on its own: deleting it touches no other.
 *
 * | Source            | Text               | Scope              |
 * | ----------------- | ------------------ | ------------------ |
 * | `WorkItem`        | title, description | its project        |
 * | `WorkItemComment` | the comment        | the item's project |
 * | `Page`            | title, body        | its project, or none for a workspace page |
 * | `PageComment`     | the comment        | the page's         |
 *
 * Left out, as full text leaves them out: intake requests, templates, a page's
 * versions and what is inside an attached file.
 *
 * `read` is the index's and asks nobody's visibility; `cite` is what a person
 * or an agent sees, and has no rule of its own. It goes through the reads the
 * module's search answers from (`findSearchRows`), which carry the caller's
 * visible projects: a live record of a live, unarchived project the caller
 * sees, or a workspace page. So a guest, a role without the key, an API key's
 * other projects and an agent session's are refused here exactly as they are
 * there, and a comment is as visible as what it is on.
 */
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { mayReadPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { KnowledgeTextRepository } from '@/app-layer/repositories/pm/KnowledgeTextRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { ModuleKnowledge, ModuleKnowledgeSource, ModuleSourceCitation, ModuleSourceText } from '@/lib/modules/knowledge-source-types';
import { commentKnowledgeText, pageKnowledgeText, workItemKnowledgeText } from '@/lib/pm/search/knowledge';

type Citations = Map<string, ModuleSourceCitation>;

/** The texts by id; a record with nothing to index has no entry. */
const textsOf = (rows: ReadonlyArray<{ id: string; projectId: string | null; text: string }>): Map<string, ModuleSourceText> =>
    new Map(rows.flatMap((r) => (r.text === '' ? [] : [[r.id, { text: r.text, moduleScopeId: r.projectId }] as const])));

async function citeWorkItems(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Citations> {
    if (ids.length === 0 || !mayReadWorkItems(ctx)) return new Map();
    const rows = await WorkItemRepository.findSearchRows(db, ctx, await visibleProjects(ctx, db), ids);
    return new Map(
        rows.map((r) => {
            const key = formatKey(r.keyPrefix, r.number);
            return [
                r.id,
                {
                    record: { source: 'WorkItem', id: r.id },
                    title: r.title,
                    label: key,
                    href: `/t/${ctx.tenantSlug ?? ''}/pm/work-items/${encodeURIComponent(key)}`,
                },
            ];
        }),
    );
}

async function citePages(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Citations> {
    if (ids.length === 0 || !mayReadPages(ctx)) return new Map();
    const rows = await PageRepository.findSearchRows(db, ctx, await visibleProjects(ctx, db), ids);
    return new Map(
        rows.map((r) => [r.id, { record: { source: 'Page', id: r.id }, title: r.title, label: null, href: `/t/${ctx.tenantSlug ?? ''}/pm/pages/${r.id}` }]),
    );
}

/** The comments' citations: each that of the record it is on, where `cite` gives one. */
async function citeByRecord(
    db: PrismaTx,
    ctx: RequestContext,
    ids: readonly string[],
    on: 'workItemId' | 'pageId',
    cite: (recordIds: readonly string[]) => Promise<Citations>,
): Promise<Citations> {
    const comments = (await KnowledgeTextRepository.commentRecords(db, ctx, ids)).flatMap((c) => {
        const recordId = c[on];
        return recordId === null ? [] : [{ id: c.id, recordId }];
    });
    const records = await cite([...new Set(comments.map((c) => c.recordId))]);
    return new Map(
        comments.flatMap((c) => {
            const record = records.get(c.recordId);
            return record ? [[c.id, record] as const] : [];
        }),
    );
}

const workItem: ModuleKnowledgeSource = {
    name: 'WorkItem',
    mayRead: mayReadWorkItems,
    read: async (db, ctx, ids, options) =>
        textsOf((await KnowledgeTextRepository.workItems(db, ctx, ids, options)).map((r) => ({ ...r, text: workItemKnowledgeText(r) }))),
    cite: citeWorkItems,
};

const workItemComment: ModuleKnowledgeSource = {
    name: 'WorkItemComment',
    mayRead: mayReadWorkItems,
    read: async (db, ctx, ids, options) =>
        textsOf((await KnowledgeTextRepository.itemComments(db, ctx, ids, options)).map((r) => ({ ...r, text: commentKnowledgeText(r.body) }))),
    cite: async (db, ctx, ids) =>
        mayReadWorkItems(ctx) ? citeByRecord(db, ctx, ids, 'workItemId', (items) => citeWorkItems(db, ctx, items)) : new Map(),
};

const page: ModuleKnowledgeSource = {
    name: 'Page',
    mayRead: mayReadPages,
    read: async (db, ctx, ids, options) =>
        textsOf((await KnowledgeTextRepository.pages(db, ctx, ids, options)).map((r) => ({ ...r, text: pageKnowledgeText(r) }))),
    cite: citePages,
};

const pageComment: ModuleKnowledgeSource = {
    name: 'PageComment',
    mayRead: mayReadPages,
    read: async (db, ctx, ids, options) =>
        textsOf((await KnowledgeTextRepository.pageComments(db, ctx, ids, options)).map((r) => ({ ...r, text: commentKnowledgeText(r.body) }))),
    cite: async (db, ctx, ids) =>
        mayReadPages(ctx) ? citeByRecord(db, ctx, ids, 'pageId', (pages) => citePages(db, ctx, pages)) : new Map(),
};

export const pmKnowledge: ModuleKnowledge = {
    openWith: 'PM_KNOWLEDGE',
    sources: [workItem, workItemComment, page, pageComment],
};
