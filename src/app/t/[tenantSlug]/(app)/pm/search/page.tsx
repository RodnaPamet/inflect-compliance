import { getTenantCtx } from '@/app-layer/context';
import { mayReadPages } from '@/app-layer/policies/pm/page';
import { assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { searchFiles, searchPageFiles } from '@/app-layer/usecases/pm/attachment-search';
import { searchPages } from '@/app-layer/usecases/pm/page-search';
import { searchWorkspace } from '@/app-layer/usecases/pm/search';
import { PmSearchView } from '@/components/pm/search/PmSearchView';
import { normaliseSearchQuery } from '@/lib/pm/search/query';
import { isPmKnowledgeOpen } from '@/lib/pm/search/knowledge-config';
import { isKeyOfHit, withNameHits } from '@/lib/pm/search/rank';
import { MAX_PER_TYPE_LIMIT } from '@/lib/pm/search/types';
import { orNotFound } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's search page (Islestone modules A11c, A11d and A32g): the same reads
 * as the quick-open palette's (`searchWorkspace`, `searchPages` for who may read
 * pages, and both by an attached file's name), with up to `MAX_PER_TYPE_LIMIT` of each kind. Islestone answers a search in its palette alone; a module here has
 * a page of its own, as the CRM's. The query is in the address, so a search is
 * a link; it is never logged. Where the deployment opened search by meaning
 * (6.5c), the page asks for what is related once it is shown; a key that named
 * its record says nothing to be near to, so then it does not.
 */
export default async function PmSearchPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const raw = (await searchParams).q;
    const query = normaliseSearchQuery(Array.isArray(raw) ? raw[0] : raw);
    const ctx = await getTenantCtx({ tenantSlug });
    await orNotFound(() => assertCanReadWorkConfig(ctx));
    const limit = { perTypeLimit: MAX_PER_TYPE_LIMIT };
    if (!query) return <PmSearchView query={query} answer={null} pages={null} />;
    const readsPages = mayReadPages(ctx);
    const [answer, files, pages, pageFiles] = await Promise.all([
        searchWorkspace(ctx, query, limit),
        searchFiles(ctx, query, limit),
        readsPages ? searchPages(ctx, query, limit) : null,
        readsPages ? searchPageFiles(ctx, query, limit) : null,
    ]);
    return <PmSearchView query={query} answer={withNameHits(answer, files)} pages={pages && withNameHits(pages, pageFiles)} related={isPmKnowledgeOpen() && !isKeyOfHit(answer.hits)} />;
}
