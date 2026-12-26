/**
 * Drawing and filing an electrical design's documentation pack PDF (Islestone module
 * A34j; Islestone's `usecases/electrical-pack-pdf-render.ts`, sub-phase 4.6g, same
 * licensor; its owner decisions 408, 417 and 593), run by the
 * `pm-electrical-pack-pdf` job as the person who asked, re-resolved: never as the
 * workspace's system user. It is one file for everybody who reads the canvas, so it names
 * the work items of the canvas's own project and of those everybody sees, and one of a
 * private project (8.4b) as the drawing names it to whoever may not read it.
 *
 *   1. in one read transaction, whether that person may still ask is asked again,
 *      then the stored drawing, the work items it names, the canvas's files and its
 *      underlays' are read;
 *   2. the underlays are read and re-encoded outside any transaction: a file's checked
 *      preview copy, never the original, sized for print, within the PDF's limits. One
 *      that cannot be read is left out and named;
 *   3. `renderElectricalPackPdf` draws it, in the workspace's language;
 *   4. it is filed as the canvas's one live PDF, in place of the last, with one
 *      `ELECTRICAL_PACK_PDF_FILED` entry (`./generated-file.ts`). The file check then
 *      takes it like any upload: nothing here calls it clean.
 */
import { createHash } from 'node:crypto';

import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { logEvent } from '@/app-layer/events/audit';
import { mayEditPages } from '@/app-layer/policies/pm/page';
import { openProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { FileRepository, onPage, type PackFileRow } from '@/app-layer/repositories/pm/FileRepository';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { workspaceReportWording } from '@/lib/pdf/wording';
import { canvasContentRecords } from '@/lib/pm/canvas/restore';
import { WORK_ITEM_SHAPE_TYPE, type CanvasRecord } from '@/lib/pm/canvas/schema';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { electricalPackOf, PACK_PDF_UNDERLAY_READ_MAX_BYTES, PACK_PDF_UNDERLAYS_MAX, PACK_PDF_UNDERLAYS_READ_TOTAL_MAX_BYTES, packUnderlayRecord, planPackUnderlays, type PackPdfSource, type PackUnderlayLine } from '@/lib/pm/electrical/pack';
import { underlayPixelSizes, type DrawingUnderlayImage } from '@/lib/pm/electrical/pack-drawing';
import { PACK_DRAWING_ROOM, packPdfWords, renderElectricalPackPdf } from '@/lib/pm/electrical/pack-pdf';
import { ELECTRICAL_SHAPE_TYPE } from '@/lib/pm/electrical/spec';
import { assertPmFileKey } from '@/lib/pm/files/keys';
import { configuredFileStore, providerOf } from '@/lib/pm/files/storage';
import { line } from '@/lib/pm/pdf-draw';

import { readPackFiles, underlayFileOf } from './electrical-pack';
import { packPage, savedAtOf, type PackRefusal } from './electrical-pack-pdf';
import { MAX_INPUT_PIXELS } from './file-thumbnail';
import { fileGeneratedPdf } from './generated-file';

export type ElectricalPackPdfOutcome =
    | { outcome: 'FILED'; uploadId: string; attachmentId: string; bytes: number }
    /** The person may no longer ask, or the canvas no longer has a pack. */
    | { outcome: PackRefusal | 'ARCHIVED' | 'REFUSED' | 'NO_STORAGE' };

/** An underlay is re-encoded for this density at its printed size, and never past the edge of a preview copy. */
const UNDERLAY_DPI = 150;
const UNDERLAY_EDGE_PX = 2560;
/** At most this many work items a drawing names are read for their keys: a canvas holds no more shapes. */
const DRAWING_ITEMS_MAX = 2_000;

/** The work items a drawing names: its symbols' links and its work item shapes. */
export function drawingItemIds(records: readonly CanvasRecord[]): string[] {
    const ids = new Set<string>();
    for (const record of records) {
        if (record.typeName !== 'shape' || (record.type !== ELECTRICAL_SHAPE_TYPE && record.type !== WORK_ITEM_SHAPE_TYPE)) continue;
        const { workItemId } = record.props as { workItemId?: unknown };
        if (typeof workItemId === 'string') ids.add(workItemId);
    }
    return [...ids].sort().slice(0, DRAWING_ITEMS_MAX);
}

/** What everybody who reads the canvas may be told of: whoever asked for the PDF may be in more. */
async function readersSight(db: PrismaTx, ctx: RequestContext, projectId: string | null): Promise<ProjectVisibility> {
    const open = await openProjects(db, ctx.tenantId);
    return open.kind === 'ALL' || projectId === null ? open : { kind: 'GRANTED', projectIds: [...open.projectIds, projectId] };
}

async function readForPdf(db: PrismaTx, ctx: RequestContext, pageId: string) {
    const found = await packPage(db, ctx, pageId);
    if ('refused' in found) return found.refused;
    if (found.archived) return 'ARCHIVED' as const;
    const contentJson = (await PageContentRepository.readProjection(db, ctx, pageId))?.contentJson ?? null;
    const records = contentJson === null ? [] : [...(canvasContentRecords(contentJson)?.values() ?? [])];
    const items = await WorkItemRepository.refsByIds(db, ctx, await readersSight(db, ctx, found.page.projectId), drawingItemIds(records));
    const { datasheets, underlayRows } = await readPackFiles(db, ctx, pageId, records);
    return {
        page: found.page,
        records,
        contentHash: createHash('sha256').update(contentJson ?? '').digest('hex'),
        items: new Map(items.map((i) => [i.id, { key: formatKey(i.project.keyPrefix, i.number), title: i.title }])),
        datasheets,
        underlayRows,
        workspaceName: await ChecklistRecordRepository.workspaceNameOf(db, ctx),
        wording: await workspaceReportWording(db, ctx.tenantId),
    };
}

/** One preview copy's bytes, or null past `max`. */
async function readPreviewCopy(tenantId: string, file: PackFileRow['storedFile'], key: string, max: number): Promise<Buffer | null> {
    assertPmFileKey(key, tenantId);
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of providerOf(file.provider).readStream(key)) {
        const part = Buffer.from(chunk as Uint8Array);
        total += part.length;
        if (total > max) return null;
        chunks.push(part);
    }
    return Buffer.concat(chunks);
}

interface PixelSize {
    width: number;
    height: number;
}

/** The size each file's picture is re-encoded to: the largest that any shape drawing it needs. */
function wantedSizes(records: readonly CanvasRecord[], drawn: ReadonlyArray<PackUnderlayLine & { attachmentId: string }>): Map<string, PixelSize> {
    const sizes = underlayPixelSizes(records, new Set(drawn.map((u) => u.shapeId)), PACK_DRAWING_ROOM, { dpi: UNDERLAY_DPI, maxEdge: UNDERLAY_EDGE_PX });
    const wanted = new Map<string, PixelSize>();
    for (const { shapeId, attachmentId } of drawn) {
        const size = sizes.get(shapeId) ?? { width: UNDERLAY_EDGE_PX, height: UNDERLAY_EDGE_PX };
        const held = wanted.get(attachmentId) ?? size;
        wanted.set(attachmentId, { width: Math.max(held.width, size.width), height: Math.max(held.height, size.height) });
    }
    return wanted;
}

/**
 * The underlays' pictures as JPEG on white, each file read once. The lines come back
 * as the PDF states them: one past the limits or that cannot be read is not drawn.
 */
export async function encodeUnderlays(ctx: RequestContext, records: readonly CanvasRecord[], lines: readonly PackUnderlayLine[], rows: ReadonlyMap<string, PackFileRow>): Promise<{ lines: PackUnderlayLine[]; images: Map<string, DrawingUnderlayImage> }> {
    const drawn = lines.flatMap((u) => (u.state === 'drawn' && u.attachmentId !== null ? [{ ...u, attachmentId: u.attachmentId }] : []));
    const pictures = new Map<string, Buffer | 'unreadable' | 'overLimit'>();
    if (drawn.length > 0) {
        // Loaded here, so only the worker that runs this job holds the library.
        const { default: sharp } = await import('sharp');
        let left = PACK_PDF_UNDERLAYS_READ_TOTAL_MAX_BYTES;
        for (const [attachmentId, size] of wantedSizes(records, drawn)) {
            const file = rows.get(attachmentId)?.storedFile;
            try {
                // guardrail-allow: n+1 — one stored object an underlay drawn, at most PACK_PDF_UNDERLAYS_MAX.
                const bytes = file?.previewKey ? await readPreviewCopy(ctx.tenantId, file, file.previewKey, Math.min(PACK_PDF_UNDERLAY_READ_MAX_BYTES, left)) : Buffer.alloc(0);
                if (bytes === null) {
                    pictures.set(attachmentId, 'overLimit');
                    continue;
                }
                left -= bytes.length;
                const picture = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, animated: false, failOn: 'error' }).resize({ ...size, fit: 'inside', withoutEnlargement: true });
                pictures.set(attachmentId, await picture.flatten({ background: '#ffffff' }).jpeg({ quality: 75 }).toBuffer());
            } catch (err) {
                pictures.set(attachmentId, 'unreadable');
                logger.info("an underlay was not drawn in a documentation pack's PDF", { component: 'pm-electrical', attachmentId, error: err instanceof Error ? err.name : 'unknown' });
            }
        }
    }
    const images = new Map<string, DrawingUnderlayImage>();
    const stated = lines.map((u): PackUnderlayLine => {
        if (u.state !== 'drawn' || u.attachmentId === null) return u;
        const picture = pictures.get(u.attachmentId) ?? 'unreadable';
        if (typeof picture === 'string') return { ...u, state: picture };
        images.set(u.shapeId, { attachmentId: u.attachmentId, data: picture });
        return u;
    });
    return { lines: stated, images };
}

/** Draw and file one canvas's pack. The caller queues the file check of a `FILED` outcome's upload. */
export async function fileElectricalPackPdf(ctx: RequestContext, pageId: string, { now = () => new Date() }: { now?: () => Date } = {}): Promise<ElectricalPackPdfOutcome> {
    if (!mayEditPages(ctx)) return { outcome: 'REFUSED' };
    const store = configuredFileStore();
    if (!store) return { outcome: 'NO_STORAGE' };
    const read = await runInPmReadContext(ctx, (db) => readForPdf(db, ctx, pageId));
    if (typeof read === 'string') return { outcome: read };

    const { page, records, underlayRows, wording } = read;
    const words = await packPdfWords(wording.locale);
    const pack = electricalPackOf(records);
    const files = new Map([...underlayRows].map(([id, row]) => [id, underlayFileOf(row)]));
    const underlays = await encodeUnderlays(ctx, records, planPackUnderlays(pack.underlays, files, { max: PACK_PDF_UNDERLAYS_MAX }), underlayRows);
    const body = await renderElectricalPackPdf({
        workspaceName: read.workspaceName,
        pageTitle: page.title,
        savedAt: page.contentUpdatedAt,
        generatedAt: now(),
        contentHash: read.contentHash,
        pack,
        records,
        items: read.items,
        datasheets: read.datasheets,
        underlays: underlays.lines,
        underlayImages: underlays.images,
        wording,
        words,
    });

    const source: PackPdfSource = { savedAt: savedAtOf(page), ...packUnderlayRecord(underlays.lines, files) };
    const filed = await fileGeneratedPdf(ctx, store, body, async (db, file): Promise<ElectricalPackPdfOutcome> => {
        // Asked again where it is filed: the canvas may have gone, or been archived, while it was drawn.
        const found = await packPage(db, ctx, pageId);
        if ('refused' in found) return { outcome: found.refused };
        if (found.archived) return { outcome: 'ARCHIVED' };
        const replacedId = (await FileRepository.pagePdf(db, ctx, pageId))?.id ?? null;
        const fileName = words('pack.pdf.fileName', { title: Array.from(line(page.title)).slice(0, 150).join('') || words('pack.heading') });
        const { storedFileId, ...made } = await file({ parent: 'PAGE', place: onPage(pageId), fileName, replacedId, at: now() });
        await FileRepository.setPackSource(db, ctx, made.attachmentId, { ...source });
        await logEvent(db, ctx, {
            action: 'ELECTRICAL_PACK_PDF_FILED',
            entityType: 'Page',
            entityId: pageId,
            details: "An electrical design's documentation pack was filed as a PDF",
            detailsJson: { category: 'entity_lifecycle', entityName: 'Attachment', operation: 'created' },
            metadata: { attachmentId: made.attachmentId, storedFileId, byteCount: body.length, underlaysDrawn: underlays.images.size, contentHash: read.contentHash, replacedAttachmentId: replacedId },
        });
        return { outcome: 'FILED', ...made, bytes: body.length };
    });
    logger.info('electrical pack PDF', { component: 'pm-electrical', pageId, outcome: filed.outcome });
    return filed;
}
