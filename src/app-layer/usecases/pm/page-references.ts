/**
 * What a PM page's content reads as text for one reader (Islestone module
 * A27a; Islestone's `usecases/page-version.ts`, `resolveReferences`, sub-phase
 * 4.1e, same licensor; its 4.1c rule 8): the people, work items and pages the
 * document names by id, each resolved under the reader's visibility at that
 * moment. An item's key and a person's name are for a reader of work items
 * only; whatever the reader may not see reads "No access" or "Unknown person",
 * alike for a missing, a deleted and an unreadable one, never its title or id.
 *
 * The compare's Markdown (A27a) and the export (A27c) come from here, so
 * neither can show more than the other.
 */
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { appLink } from '@/app-layer/notifications/app-link';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import { referenceIdsOf, type PageJsonNode, type PageReferenceResolver, type PageTextLabels } from '@/lib/pm/pages/markdown';

/** At most this many references of each kind are resolved for one content (the store's own bound). */
const REFERENCES_MAX = 500;

export async function resolvePageReferences(db: PrismaTx, ctx: RequestContext, doc: PageJsonNode): Promise<PageReferenceResolver> {
    const ids = referenceIdsOf(doc);
    const v = await visibleProjects(ctx, db);
    const readsWork = mayReadWorkItems(ctx);
    const [items, pages, people] = await Promise.all([
        readsWork ? WorkItemRepository.keyTitlesByIds(db, ctx, v, ids.workItems.slice(0, REFERENCES_MAX)) : [],
        PageRepository.refsByIds(db, ctx, v, ids.pages.slice(0, REFERENCES_MAX)),
        readsWork ? PmMemberRepository.partiesOf(db, ctx, ids.people.slice(0, REFERENCES_MAX)) : new Map<string, { name: string | null }>(),
    ]);
    // Absolute: the text is read outside the app.
    const slug = ctx.tenantSlug ?? '';
    const itemById = new Map(items.map((r) => [r.id, formatKey(r.keyPrefix, r.number)]));
    const pageById = new Map(pages.map((p) => [p.id, p.title]));
    return {
        item: (id) => {
            const key = itemById.get(id);
            return key === undefined ? null : { key, href: appLink(`/t/${slug}/pm/work-items/${encodeURIComponent(key)}`) };
        },
        page: (id) => {
            const title = pageById.get(id);
            return title === undefined ? null : { title, href: appLink(`/t/${slug}/pm/pages/${encodeURIComponent(id)}`) };
        },
        person: (id) => people.get(id)?.name ?? null,
    };
}

/** The words the server writes into a page's Markdown, in the reader's language: the keys the editor shows. */
export async function pageTextLabels(locale: string): Promise<PageTextLabels> {
    const editor = await workspaceTranslator(locale, 'modules.pm.pages.editor');
    const itemText = await workspaceTranslator(locale, 'modules.pm.itemText');
    return {
        tones: { info: editor('tones.info'), success: editor('tones.success'), warning: editor('tones.warning'), danger: editor('tones.danger') },
        noAccess: editor('refs.noAccess'),
        unknownPerson: itemText('unknownPerson'),
        image: editor('image.insert'),
    };
}
