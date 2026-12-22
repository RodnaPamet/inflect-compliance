/**
 * What a PM page's references read, and who follows a page (Islestone module
 * A26a; Islestone's `usecases/page-links.ts`, sub-phase 4.1c, same licensor;
 * its owner decisions 353, 354 and 364). All under `pm_pages.view`:
 *
 *   - `getPageRefs`: a page link's chip, the page's current title, at most 100
 *     ids in one statement, "No access" alike for a missing, deleted or
 *     unreadable page.
 *   - `getPageMentions`: the people the page's body has recorded. A person
 *     chip is drawn only for them; any other mention node reads as plain
 *     text, as an unrecorded mention in item text does.
 *   - `getPageWatch`, `watchPage`, `unwatchPage`: whoever may read a page may
 *     follow it or stop. Audited `PAGE_WATCHER_ADDED` and
 *     `PAGE_WATCHER_REMOVED` with `self: true`.
 */
import { assertCanReadPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { MentionRepository } from '@/app-layer/repositories/pm/MentionRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PageWatcherRepository } from '@/app-layer/repositories/pm/PageWatcherRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import { badRequest } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { PAGE_REFS_MAX, type PageMentionsData, type PageRefData, type PageWatchData } from '@/lib/pm/pages/types';

import { loadReadablePage, logPageWatch } from './page';

export async function getPageRefs(ctx: RequestContext, ids: readonly string[]): Promise<{ refs: PageRefData[] }> {
    await assertCanReadPages(ctx);
    const unique = [...new Set(ids)];
    if (unique.length > PAGE_REFS_MAX) throw badRequest(`Name at most ${PAGE_REFS_MAX} pages by id.`, { reason: 'TOO_MANY_REFS' });
    if (unique.length === 0) return { refs: [] };
    const rows = await runInPmReadContext(ctx, async (db) => PageRepository.refsByIds(db, ctx, await visibleProjects(ctx, db), unique));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return {
        refs: unique.map((id): PageRefData => {
            const r = byId.get(id);
            return r ? { id, access: 'read', title: r.title, projectId: r.projectId } : { id, access: 'none' };
        }),
    };
}

export async function getPageMentions(ctx: RequestContext, pageId: string): Promise<PageMentionsData> {
    await assertCanReadPages(ctx, pageId);
    return runInPmReadContext(ctx, async (db) => {
        const { page } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
        return { mentions: [...(await MentionRepository.listForPage(db, ctx, page.id))].sort() };
    });
}

export async function getPageWatch(ctx: RequestContext, pageId: string): Promise<PageWatchData> {
    await assertCanReadPages(ctx, pageId);
    return runInPmReadContext(ctx, async (db) => {
        await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
        const watching = await PageWatcherRepository.isWatching(db, ctx, pageId, ctx.userId);
        return { watching, watchers: await PageWatcherRepository.count(db, ctx, pageId) };
    });
}

async function changeWatch(ctx: RequestContext, pageId: string, watching: boolean): Promise<PageWatchData> {
    await assertCanReadPages(ctx, pageId);
    return runInPmContext(ctx, async (db) => {
        const { page } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
        let changed: boolean;
        if (watching) {
            // The row names the member: their membership is read FOR KEY SHARE first, as every such writer does.
            const present = await PmMemberRepository.pageReadersAmong(db, ctx, page.projectId, [ctx.userId], true);
            if (present.size === 0) throw badRequest('Only an active member can watch a page.', { reason: 'NOT_A_MEMBER' });
            changed = (await PageWatcherRepository.addMany(db, ctx, pageId, [ctx.userId])).length > 0;
        } else {
            changed = await PageWatcherRepository.remove(db, ctx, pageId, ctx.userId);
        }
        if (changed) await logPageWatch(db, ctx, page, ctx.userId, { watching });
        return { watching, watchers: await PageWatcherRepository.count(db, ctx, pageId) };
    });
}

export function watchPage(ctx: RequestContext, pageId: string): Promise<PageWatchData> {
    return changeWatch(ctx, pageId, true);
}

export function unwatchPage(ctx: RequestContext, pageId: string): Promise<PageWatchData> {
    return changeWatch(ctx, pageId, false);
}
