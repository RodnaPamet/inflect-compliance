/**
 * Who may read, make and change the PM module's pages (Islestone module A24;
 * Islestone's `page.policies.ts`, sub-phase 4.1a, same licensor; its owner
 * decisions 339 and 342), on the module's keys (the module map, section 5):
 * `pm_pages.view` reads pages in the trees one can see, `.create` makes them,
 * `.edit` renames, moves and reorders them (from A25 the body), `.comment`
 * comments, replies and resolves (A26b), `.delete` deletes and restores them and reads the Deleted list. The
 * module's Owners, Admins and Members hold all, its Viewers `view`, a Guest
 * nothing.
 *
 * No page is narrower than its tree: a project page is readable exactly when
 * its project is visible and live, a workspace page by every holder of
 * `pm_pages.view`. An archived project's pages are readable and take no write
 * (409 `PROJECT_ARCHIVED`, decided in the usecases).
 *
 * The keys come from the person's role in the module (owner decision 802).
 * Each rule is a predicate the pages ask on the server (`pageAffordances`) and
 * the usecases assert (`assertPm`, which audits a refusal).
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey } from '@/app-layer/usecases/pm/policy';
import { mayUsePersonTools } from '@/lib/mcp/person-tools';
import type { McpToolCaller } from '@/lib/mcp/tools/types';
import type { PageAffordances } from '@/lib/pm/pages/types';

export type PageViewer = Pick<RequestContext, 'appPermissions'>;

export const mayReadPages = (ctx: PageViewer) => holdsPmKey(ctx, 'pm_pages', 'view');
export const mayCreatePages = (ctx: PageViewer) => mayReadPages(ctx) && holdsPmKey(ctx, 'pm_pages', 'create');
export const mayEditPages = (ctx: PageViewer) => mayReadPages(ctx) && holdsPmKey(ctx, 'pm_pages', 'edit');
export const mayCommentOnPages = (ctx: PageViewer) => mayReadPages(ctx) && holdsPmKey(ctx, 'pm_pages', 'comment');
export const mayDeletePages = (ctx: PageViewer) => mayReadPages(ctx) && holdsPmKey(ctx, 'pm_pages', 'delete');

/**
 * Whether a tool may answer this caller from page texts: a person who reads
 * pages, where the module's tools for a person alone may be used. So it is one
 * answer to one question, whether a page is read whole (`pm_get_page`) or found
 * by meaning (`pm_find_related`): may agents read pages? (6.4's owner question
 * 4, 6.5's owner question 3; `src/lib/mcp/person-tools.ts`.)
 */
export const mayReadPagesByTool = (ctx: RequestContext, { askedInAssistant }: McpToolCaller) =>
    mayUsePersonTools({ ctx, askedInAssistant }) && mayReadPages(ctx);

/** What the caller may do in a tree, or on a page of it: nothing but reading in an archived project's tree. */
export function pageAffordances(ctx: PageViewer, opts: { archived?: boolean } = {}): PageAffordances {
    const writable = !opts.archived;
    return {
        view: mayReadPages(ctx),
        create: writable && mayCreatePages(ctx),
        edit: writable && mayEditPages(ctx),
        delete: writable && mayDeletePages(ctx),
    };
}

/** The module gate and `pm_pages.view`, a refusal audited. */
export const assertCanReadPages = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_pages', 'view'], 'Page', id);
/** The module gate and `pm_pages.create`, a refusal audited. */
export const assertCanCreatePages = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_pages', 'create'], 'Page', id);
/** The module gate and `pm_pages.edit`, a refusal audited. */
export const assertCanEditPages = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_pages', 'edit'], 'Page', id);
/** The module gate and `pm_pages.comment`, a refusal audited. */
export const assertCanCommentOnPages = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_pages', 'comment'], 'Page', id);
/** The module gate and `pm_pages.delete`, a refusal audited. */
export const assertCanDeletePages = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_pages', 'delete'], 'Page', id);
