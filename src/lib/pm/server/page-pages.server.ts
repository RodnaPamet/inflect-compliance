/**
 * What the PM module's page views read on the server (Islestone module A24;
 * Islestone's `page-pages.server.ts`, sub-phase 4.1a, same licensor): the
 * request context (`getTenantCtx`: membership, the workspace MFA gate and the
 * module gate the API asks), a tree with its top level and the writes it
 * offers (`pageAffordances`, the predicates the usecases assert), or a page
 * with its breadcrumb, and the trees a page may move to (the workspace's and
 * every live, unarchived project the reader sees). A reader without
 * `pm_pages.view`, an unknown or invisible project and an unknown, deleted or
 * invisible page are a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { canvasAffordances } from '@/app-layer/policies/pm/canvas';
import { mayReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import type { RequestContext } from '@/app-layer/types';
import { isElectricalDesignOn } from '@/app-layer/usecases/pm/electrical-design-settings';
import { getPage, getPageTree } from '@/app-layer/usecases/pm/page';
import { printPage } from '@/app-layer/usecases/pm/page-export';
import { listPageVersions } from '@/app-layer/usecases/pm/page-version';
import { listProjects } from '@/app-layer/usecases/pm/project';
import { getPublicLinkState } from '@/app-layer/usecases/pm/public-link';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import { notFound } from '@/lib/errors/types';
import type { CanvasPageItems } from '@/lib/pm/canvas/work-items';
import type { PageAffordances, PageChildren, PageDetail, PagePrintData, PageScope, PageTreeKey, PageTreeOption } from '@/lib/pm/pages/types';
import type { PageVersionsData } from '@/lib/pm/pages/versions';
import type { PublicLinkState } from '@/lib/pm/public-links/types';

import { orNotFound } from './work-item-pages.server';

/** The workspace's tree and every live, unarchived project the reader sees, by name. */
async function moveTrees(ctx: RequestContext, workspaceLabel: string): Promise<PageTreeOption[]> {
    const projects = mayReadWorkConfig(ctx) ? await listProjects(ctx) : [];
    return [{ key: { kind: 'workspace' }, label: workspaceLabel }, ...projects.map((p) => ({ key: { kind: 'project' as const, projectId: p.id }, label: `${p.name} (${p.keyPrefix})`, project: { name: p.name, keyPrefix: p.keyPrefix, isPrivate: p.isPrivate } }))];
}

/** The project's tree, by the key prefix in the address (an archived project's is readable). */
async function projectTree(ctx: RequestContext, keyPrefix: string): Promise<PageTreeKey> {
    const project = (await listProjects(ctx, { includeArchived: true })).find((p) => p.keyPrefix === keyPrefix.toUpperCase());
    if (!project) throw notFound('Project not found');
    return { kind: 'project', projectId: project.id };
}

export interface PageTreePageData {
    scope: PageScope;
    children: PageChildren;
    affordances: PageAffordances;
    trees: PageTreeOption[];
    /** "New canvas" offers an electrical design (A34e). */
    electricalDesign: boolean;
}

/** Workspace pages (`keyPrefix` null) or a project's Pages, by its key prefix. */
export async function pageTreePageContext(tenantSlug: string, keyPrefix: string | null, workspaceLabel: string): Promise<PageTreePageData> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const tree = await getPageTree(ctx, keyPrefix === null ? { kind: 'workspace' } : await projectTree(ctx, keyPrefix));
        return { ...tree, trees: await moveTrees(ctx, workspaceLabel), electricalDesign: tree.affordances.create && (await isElectricalDesignOn(ctx)) };
    });
}

/** What a canvas offers with work items (A30a), the work configuration only where items may be made on it, and an electrical design's tools (A34e). */
async function canvasItems(ctx: RequestContext, { scope, page }: PageDetail): Promise<CanvasPageItems> {
    const affordances = canvasAffordances(ctx, { archived: scope.kind === 'project' && scope.archived });
    return {
        affordances,
        projectId: scope.kind === 'project' ? scope.projectId : null,
        create: affordances.createWorkItems ? { config: await getPmWorkItemViewConfig(ctx), affordances: workItemAffordances(ctx) } : null,
        electrical: page.canvasKind === 'ELECTRICAL_DESIGN' && (await isElectricalDesignOn(ctx)),
    };
}

export async function pagePageContext(
    tenantSlug: string,
    pageId: string,
    workspaceLabel: string,
): Promise<{ detail: PageDetail; trees: PageTreeOption[]; canvas: CanvasPageItems | undefined; publicLink: PublicLinkState | null }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const detail = await getPage(ctx, pageId);
        const isCanvas = detail.page.kind === 'CANVAS';
        return {
            detail,
            trees: await moveTrees(ctx, workspaceLabel),
            canvas: isCanvas ? await canvasItems(ctx, detail) : undefined,
            // What the page says of its public link (8.4e); a canvas has none.
            publicLink: isCanvas ? null : await getPublicLinkState(ctx, { pageId }),
        };
    });
}

/** A page's versions (A27b): the list as the route answers it. */
export async function pageVersionsPageContext(tenantSlug: string, pageId: string): Promise<PageVersionsData> {
    return orNotFound(async () => listPageVersions(await getTenantCtx({ tenantSlug }), pageId));
}

/** A page to print (A27c); reading it is recorded as an export. */
export async function pagePrintContext(tenantSlug: string, pageId: string, options: { pack: boolean }): Promise<PagePrintData> {
    return orNotFound(async () => printPage(await getTenantCtx({ tenantSlug }), pageId, options));
}
