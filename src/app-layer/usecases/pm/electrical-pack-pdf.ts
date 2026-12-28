/**
 * An electrical design's documentation pack PDF: who may ask for it, and what a reader
 * sees of it (Islestone module A34j; Islestone's `usecases/electrical-pack-pdf.ts`,
 * sub-phase 4.6g, same licensor; its owner decisions 408, 417, 593 and 596). The worker
 * draws and files it (`./electrical-pack-pdf-file.ts`); no PDF library here.
 *
 *   - `requestElectricalPackPdf` (`pm_pages.edit`): a person who may change the canvas
 *     asks for its PDF: an electrical design in an unarchived tree, the workspace's
 *     setting on, and a file store. Recorded as `PAGE_EXPORTED` with the format `pdf`,
 *     then queued, one a canvas at a time.
 *   - `getElectricalPackPdf` (`pm_pages.view`): the live PDF as any file of the canvas
 *     is read, whether it is stale, and whether the reader may ask for one.
 *
 * The PDF is a file of its canvas: downloaded and previewed through the page's own
 * file routes once its malware check has answered, never listed among the canvas's
 * files, and never removed by a person (`./page-attachment.ts`).
 *
 * It was drawn for everybody who read the canvas that day, and names work items. A
 * canvas moves to where others read it, a project it names is made private, an item
 * moves into one: whether it may still be given is asked each time it is read
 * (`pdfMayBeRead`), so no such act has to know of it. Made again, it leaves them out.
 */
import { logEvent } from '@/app-layer/events/audit';
import { assertActingAsPerson } from '@/app-layer/policies/person-only.policies';
import { assertCanEditPages, assertCanReadPages, mayEditPages } from '@/app-layer/policies/pm/page';
import { openProjects, visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { ElectricalDesignSettingsRepository } from '@/app-layer/repositories/pm/ElectricalDesignSettingsRepository';
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import type { PageRow } from '@/app-layer/repositories/pm/PageRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, notFound, NotFoundError, type AppError } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { packUnderlaysChanged, parsePackPdfSource, type PackPdfSource } from '@/lib/pm/electrical/pack';
import type { ElectricalPackPdfData } from '@/lib/pm/electrical/types';
import { configuredFileStore } from '@/lib/pm/files/storage';

import { attachmentDataOf, uploadersOf } from './attachment';
import { underlayFileOf } from './electrical-pack';
import { storageOff } from './file-upload';
import { loadReadablePage } from './page';

export type PackRefusal = 'NOT_FOUND' | 'NOT_ELECTRICAL_DESIGN' | 'SETTING_OFF';
export type PackCanvas = Pick<PageRow, 'id' | 'title' | 'projectId' | 'contentUpdatedAt'>;
export type PackPage = { page: PackCanvas; archived: boolean } | { refused: PackRefusal };

/** When the canvas's drawing was last stored, as a PDF made from it keeps it. */
export const savedAtOf = (page: PackCanvas): string | null => page.contentUpdatedAt?.toISOString() ?? null;

/** The canvas whose pack is asked for: readable, an electrical design, the workspace's setting on; or why it is not. */
export async function packPage(db: PrismaTx, ctx: RequestContext, pageId: string): Promise<PackPage> {
    const found = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId).catch((error: unknown) => {
        if (error instanceof NotFoundError) return null;
        throw error;
    });
    if (!found) return { refused: 'NOT_FOUND' };
    const { page, scope } = found;
    if (page.canvasKind !== 'ELECTRICAL_DESIGN') return { refused: 'NOT_ELECTRICAL_DESIGN' };
    if (!(await ElectricalDesignSettingsRepository.enabled(db, ctx))) return { refused: 'SETTING_OFF' };
    return { page, archived: scope.kind === 'project' && scope.archived };
}

function refusalOf(refused: PackRefusal): AppError {
    if (refused === 'NOT_FOUND') return notFound('Page not found', { reason: 'PAGE_NOT_FOUND' });
    if (refused === 'NOT_ELECTRICAL_DESIGN') return notFound('Only an electrical design has a documentation pack.', { reason: 'NOT_ELECTRICAL_DESIGN' });
    return new ConflictError('Electrical design is off in this workspace.', { reason: 'ELECTRICAL_DESIGN_OFF' });
}

/** A key and an agent act for nobody here. */
const isPerson = (ctx: RequestContext) => !ctx.apiKeyId && !ctx.agentId;

/** One PDF of a canvas is on its way at a time: asking again meanwhile queues nothing more. */
export const packPdfJobId = (pageId: string): string => `pm-electrical-pack-pdf-${pageId}`;

export async function requestElectricalPackPdf(ctx: RequestContext, pageId: string): Promise<{ requested: true }> {
    await assertCanEditPages(ctx, pageId);
    assertActingAsPerson(ctx, 'Making a documentation pack PDF');
    if (!configuredFileStore()) throw storageOff();
    await runInPmContext(ctx, async (db) => {
        const found = await packPage(db, ctx, pageId);
        if ('refused' in found) throw refusalOf(found.refused);
        if (found.archived) throw new ConflictError('The project is archived. Unarchive it to change its pages.', { reason: 'PROJECT_ARCHIVED' });
        await logEvent(db, ctx, {
            action: 'PAGE_EXPORTED',
            entityType: 'Page',
            entityId: found.page.id,
            details: "Asked for the drawing's documentation pack as a PDF",
            detailsJson: { category: 'data_lifecycle', operation: 'exported', recordCount: 1, model: 'Page', reason: 'pdf' },
            metadata: { format: 'pdf' },
        });
    });
    const { enqueue } = await import('@/app-layer/jobs/queue');
    await enqueue('pm-electrical-pack-pdf', { tenantId: ctx.tenantId, pageId, requestedByUserId: ctx.userId }, { jobId: packPdfJobId(pageId) });
    return { requested: true };
}

/** Whether the drawing was stored again since the PDF was drawn from it, or an underlay it drew, or could not draw yet, has changed. */
async function isStale(db: PrismaTx, ctx: RequestContext, page: PackCanvas, source: PackPdfSource | null): Promise<boolean> {
    if (source === null || source.savedAt !== savedAtOf(page)) return true;
    const named = [...source.drawn, ...source.waiting];
    if (named.length === 0) return false;
    const rows = await FileRepository.underlayFilesOfPage(db, ctx, page.id, named);
    return packUnderlaysChanged(source, new Map(rows.map((row) => [row.id, underlayFileOf(row)])));
}

/** What everybody who reads the canvas may be told of: whoever asked for the PDF may be in more. */
export async function readersSight(db: PrismaTx, ctx: RequestContext, projectId: string | null): Promise<ProjectVisibility> {
    const open = await openProjects(db, ctx.tenantId);
    return open.kind === 'ALL' || projectId === null ? open : { kind: 'GRANTED', projectIds: [...open.projectIds, projectId] };
}

/**
 * Whether everybody who reads the canvas now may be told of every work item the PDF
 * names: always while no project of the workspace is private. Otherwise an item that is
 * gone, and a PDF that does not say what it names, answer no: neither can be asked.
 */
export async function pdfMayBeRead(db: PrismaTx, ctx: RequestContext, page: Pick<PackCanvas, 'projectId'>, packSourceJson: unknown): Promise<boolean> {
    const sight = await readersSight(db, ctx, page.projectId);
    if (sight.kind === 'ALL') return true;
    const items = parsePackPdfSource(packSourceJson)?.items ?? null;
    return items !== null && (await WorkItemRepository.countOfThoseSeen(db, ctx, sight, items)) === items.length;
}

export async function getElectricalPackPdf(ctx: RequestContext, pageId: string): Promise<ElectricalPackPdfData> {
    await assertCanReadPages(ctx, pageId);
    return runInPmReadContext(ctx, async (db) => {
        const found = await packPage(db, ctx, pageId);
        if ('refused' in found) throw refusalOf(found.refused);
        const request = isPerson(ctx) && mayEditPages(ctx) && !found.archived && configuredFileStore() !== null;
        const row = await FileRepository.pagePdf(db, ctx, found.page.id);
        if (!row) return { pdf: null, stale: false, viewer: { request } };
        if (!(await pdfMayBeRead(db, ctx, found.page, row.packSourceJson))) return { pdf: null, withheld: true, stale: false, viewer: { request } };
        return {
            // Held, it is made again: neither letting it out nor another check is offered (Islestone's owner decision 596).
            pdf: { ...attachmentDataOf(ctx, row, await uploadersOf(db, ctx, [row]), false), allowable: false, recheckable: false },
            stale: await isStale(db, ctx, found.page, parsePackPdfSource(row.packSourceJson)),
            viewer: { request },
        };
    });
}
