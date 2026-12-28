/**
 * THE ANONYMOUS DOOR of the module's public links (Islestone module 8.4e; plan 4.3 of
 * phase 8): what somebody gets who opens `/pm-share/<token>`, or a picture of it, with no
 * session and no membership.
 *
 *   - ONE ANSWER FOR EVERYTHING THAT IS NOT OPEN. A token nobody ever had, one that was
 *     ended or replaced, one past its last day, a project archived, deleted or made
 *     private, a page deleted or moved, a workspace that is gone, does not hold the module
 *     in full or has switched its links off, and a deployment that has none: `null`, which
 *     the page and the picture each turn into their one 404. Nothing says which, and
 *     nothing says that a workspace exists.
 *   - ONE READ BEFORE A WORKSPACE IS KNOWN, by the hash of the token, under the bypass
 *     reason `pm-public-link-resolve`, used here and nowhere else. It answers the
 *     workspace and the link's id. Everything after runs in that workspace's context, as
 *     its system user, under its row-level security.
 *   - EVERYTHING IS ASKED AGAIN AT EVERY OPENING. That something ended a link is a
 *     convenience; that this file refuses it is the rule. Nothing is kept between two
 *     requests.
 *   - WHAT LEAVES IS NAMED, field by field, in `domain/pm/public-view.ts`, and the finished
 *     answer is held against it. The reads below never use a person's use case: whatever
 *     those learn to show stays inside.
 *   - PICTURES are the ones that stand in the page's text at that moment, by their preview
 *     copies: made again from the picture, at a bounded size and without what a camera
 *     writes into a file. The bytes are streamed through the application, because a
 *     store's own address holds the workspace's id.
 *
 * It notes the day a link was last opened, and nothing about who opened it.
 */
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { progressOf } from '@/app-layer/domain/pm/progress';
import { picturesIn, publicMilestoneState, publicPageView, publicViewOf, type PublicPicture, type PublicRoadmapView, type PublicView } from '@/app-layer/domain/pm/public-view';
import { fromEpochDay, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { mergeBounds, spanFromBounds } from '@/app-layer/domain/pm/schedule/span';
import { openProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import { MilestoneRepository } from '@/app-layer/repositories/pm/MilestoneRepository';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { PublicLinkRepository, type PublicLinkRow } from '@/app-layer/repositories/pm/PublicLinkRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { env } from '@/env';
import type { PrismaTx } from '@/lib/db-context';
import { runWithoutRls } from '@/lib/db/rls-middleware';
import { AppError } from '@/lib/errors/types';
import { resolveLocale, type Locale } from '@/lib/locale-constants';
import { logger } from '@/lib/observability/logger';
import { storedDocumentOf } from '@/lib/pm/canvas/text-document';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { previewKindOf } from '@/lib/pm/files/attachments';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import type { PageJsonNode } from '@/lib/pm/pages/markdown';
import { isPmPublicLinksOpen } from '@/lib/pm/public-links/switch';
import { readHeldModules } from '@/lib/server/module-grants.server';

import { readAttachmentFile, type FileReadScope } from './attachment';
import { dateOf, publicLinkToday, publicTokenHash } from './public-link';
import { boundsOfRow } from './roadmap';
import { resolveWorkingCalendars } from './working-calendar';

/** A link's token: 32 random bytes, base64url. Anything else is not looked up. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** A picture's word in its link's address: 16 bytes, base64url. */
const PICTURE_REF = /^[A-Za-z0-9_-]{22}$/;

/** What the public page draws: the answer, and the workspace's language, which is the only one known for somebody outside. */
export interface OpenedPublicLink {
    readonly locale: Locale;
    readonly view: PublicView;
}

interface Door {
    readonly ctx: RequestContext;
    readonly linkId: string;
    readonly locale: Locale;
}

/** The workspace an address belongs to and the link's id, while that workspace can have public links at all. */
async function doorOf(token: unknown): Promise<Door | null> {
    if (!isPmPublicLinksOpen()) return null;
    if (typeof token !== 'string' || !TOKEN.test(token)) return null;
    const row = await runWithoutRls({ reason: 'pm-public-link-resolve' }, (db) =>
        db.publicLink.findUnique({
            where: { tokenHash: publicTokenHash(token) },
            select: { id: true, tenant: { select: { id: true, slug: true, organizationId: true, deletedAt: true, defaultLocale: true } } },
        }),
    );
    // `readHeldModules` leaves out a module that is read-only: a workspace that has stopped paying shows nothing outside.
    if (!row || row.tenant.deletedAt !== null || !(await readHeldModules(row.tenant)).includes('PM')) return null;
    return {
        ctx: await buildTenantSystemJobContext({ tenantId: row.tenant.id, tenantSlug: row.tenant.slug, job: 'pm-public-link' }),
        linkId: row.id,
        locale: resolveLocale(row.tenant.defaultLocale),
    };
}

/** What everybody in the module sees of the project, archived or not at all: null for one no address may show. */
async function openProject(db: PrismaTx, ctx: RequestContext, projectId: string) {
    const v: ProjectVisibility = await openProjects(db, ctx.tenantId, [projectId]);
    const project = await ProjectRepository.getVisible(db, ctx, v, projectId);
    return project && project.archivedAt === null ? { project, v } : null;
}

async function roadmapOf(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<PublicRoadmapView | null> {
    const open = await openProject(db, ctx, projectId);
    if (!open) return null;
    const { project, v } = open;
    const rows = await WorkItemRepository.roadmapAggregate(db, ctx, v, { projectIds: [projectId], goalIds: [] });
    const calendar = (await resolveWorkingCalendars(db, ctx, [project.teamId!])).forTeam(project.teamId);
    const span = spanFromBounds(mergeBounds(rows.map(boundsOfRow)), calendar.compiled);
    const milestones = (await MilestoneRepository.listForProject(db, ctx, projectId)).map((m) => ({
        name: m.name,
        due: m.dueDate ? fromEpochDay(toEpochDay(m.dueDate)) : null,
        state: publicMilestoneState(progressOf(rows.filter((r) => r.milestoneId === m.id))),
    }));
    return {
        shows: 'roadmap',
        name: project.name,
        planned: span && { start: fromEpochDay(span.start), end: fromEpochDay(span.end) },
        due: project.dueDate ? fromEpochDay(toEpochDay(project.dueDate)) : null,
        // By their dates, those without one last, each in the project's own order.
        milestones: milestones.sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999')),
    };
}

/** A page an address may show, with its text as it is stored; null for any other. */
async function openPage(db: PrismaTx, ctx: RequestContext, pageId: string): Promise<{ title: string; doc: PageJsonNode | null } | null> {
    const page = await PageRepository.getAny(db, ctx, pageId);
    if (!page || page.deletedAt || page.kind !== 'TEXT') return null;
    if (page.projectId && !(await openProject(db, ctx, page.projectId))) return null;
    const stored = await PageContentRepository.readProjection(db, ctx, pageId);
    return { title: page.title, doc: storedDocumentOf('TEXT', stored?.contentJson ?? null) as PageJsonNode | null };
}

/** A picture's word: it can be made only from both the link and the file, so it says neither, and is another in another link. */
const pictureRef = (linkId: string, attachmentId: string): string => createHash('sha256').update(`${linkId}:${attachmentId}`).digest().subarray(0, 16).toString('base64url');

/** The pictures a page's text names that can be shown now: its own embedded files, found clean, with a preview copy. */
async function picturesOf(db: PrismaTx, ctx: RequestContext, linkId: string, pageId: string, doc: PageJsonNode | null): Promise<Map<string, PublicPicture>> {
    const named = new Set(picturesIn(doc));
    if (named.size === 0 || !isPmFilesOpen()) return new Map();
    const files = await FileRepository.listPageAttachments(db, ctx, pageId);
    return new Map(
        files
            .filter((f) => f.placement === 'EMBEDDED' && named.has(f.id) && f.storedFile.check === 'CLEAN' && f.storedFile.previewKey !== null && previewKindOf(f.storedFile.contentType) === 'image')
            .map((f) => [f.id, { ref: pictureRef(linkId, f.id), width: f.storedFile.imageWidth, height: f.storedFile.imageHeight }]),
    );
}

/** The link as it is now, when the workspace still has public links and this one still opens. */
async function linkNow(db: PrismaTx, door: Door): Promise<{ link: PublicLinkRow; today: Date } | null> {
    if (!(await PublicLinkRepository.settings(db, door.ctx))?.linksOn) return null;
    const today = dateOf(await publicLinkToday(db, door.ctx));
    const link = await PublicLinkRepository.openLink(db, door.ctx, door.linkId, today);
    return link && { link, today };
}

/** What an address shows, or null for every address that shows nothing. */
export async function openPublicLink(token: string): Promise<OpenedPublicLink | null> {
    const door = await doorOf(token);
    if (!door) return null;
    const { ctx } = door;
    const opened = await runInPmReadContext(ctx, async (db) => {
        const now = await linkNow(db, door);
        if (!now) return null;
        const { projectId, pageId } = now.link;
        if (projectId) {
            const view = await roadmapOf(db, ctx, projectId);
            return view && { ...now, view };
        }
        const page = pageId ? await openPage(db, ctx, pageId) : null;
        if (!pageId || !page) return null;
        const pictures = await picturesOf(db, ctx, door.linkId, pageId, page.doc);
        return { ...now, view: publicPageView({ ...page, pictureOf: (id) => pictures.get(id), ownOrigin: env.APP_URL ?? null }) };
    });
    if (!opened) return null;
    const view = publicViewOf(opened.view);
    if (opened.link.lastOpenedOn?.getTime() !== opened.today.getTime()) await noteOpened(ctx, opened.link.id, opened.today);
    return { locale: door.locale, view };
}

/** A convenience for whoever made the link; that it could not be written keeps nobody from reading. */
async function noteOpened(ctx: RequestContext, linkId: string, today: Date): Promise<void> {
    try {
        await runInPmContext(ctx, (db) => PublicLinkRepository.noteOpened(db, ctx, linkId, today));
    } catch (err) {
        logger.warn('the day a public link was opened was not noted', { component: 'pm-public-links', tenantId: ctx.tenantId, error: err instanceof Error ? err.message : String(err) });
    }
}

/** The bytes of one picture of a public page, or null for anything else. */
export async function openPublicPicture(token: string, ref: string): Promise<{ body: Readable; contentType: string } | null> {
    if (typeof ref !== 'string' || !PICTURE_REF.test(ref)) return null;
    const door = await doorOf(token);
    if (!door) return null;
    const { ctx } = door;
    const named = await runInPmReadContext(ctx, async (db) => {
        const pageId = (await linkNow(db, door))?.link.pageId;
        const page = pageId ? await openPage(db, ctx, pageId) : null;
        if (!pageId || !page) return null;
        const pictures = await picturesOf(db, ctx, door.linkId, pageId, page.doc);
        const attachmentId = [...pictures].find(([, picture]) => picture.ref === ref)?.[0];
        return attachmentId ? { attachmentId, pageId } : null;
    });
    if (!named) return null;
    // The module's own reading of a file does the rest: the check, the copy, the store's key. What it is one of was decided above.
    const scope: FileReadScope = {
        assertRead: async () => undefined,
        shows: async (_db, _ctx, row) => row.pageId === named.pageId && row.placement === 'EMBEDDED' && row.commentId === null,
    };
    try {
        const file = await readAttachmentFile(ctx, named.attachmentId, 'preview', scope);
        return file.kind === 'stream' && file.contentType.startsWith('image/') ? { body: file.body, contentType: file.contentType } : null;
    } catch (err) {
        // Held, removed or not made ready in between: nothing to show, and nobody to tell why.
        if (err instanceof AppError) return null;
        throw err;
    }
}
