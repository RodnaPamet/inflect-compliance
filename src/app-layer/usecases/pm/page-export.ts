/**
 * A PM page read out of the app (Islestone module A27c; Islestone's
 * `usecases/page-version.ts`, `exportPageMarkdown` and `printPage`, sub-phase
 * 4.1e, same licensor; its owner decision 365):
 *
 *   - `exportPageMarkdown` (`pm_pages.view`): the page's title and stored
 *     content as a Markdown file. What this reader may not see reads "No
 *     access", never its title; links are absolute.
 *   - `printPage` (`pm_pages.view`): the title and the validated document the
 *     print view draws, which names things by id only; an electrical design's
 *     stored records too, while the workspace has electrical design on (A34g;
 *     Islestone's decision 408): its drawing, and what its tables are read from;
 *     asked for as its documentation pack, with the canvas's files (A34h).
 *   - `recordCanvasExport` (`pm_pages.view`): a canvas's drawing, whole or the
 *     selection, as PNG or SVG (A30c; Islestone's decision 384), or one of an
 *     electrical design's tables as CSV (A34e; Islestone records none). The browser makes
 *     the file from what the reader already sees; this records it first and
 *     answers its name, so nothing unrecorded is handed out.
 *
 * A canvas (A29a) is read out as its title and its shapes' texts in a list.
 *
 * Each is recorded as `PAGE_EXPORTED` with its format, in the transaction that
 * read the page, never the title or the text: a read that cannot be recorded
 * answers nothing.
 */
import { EMPTY_PAGE_CONTENT_JSON } from '@/app-layer/domain/pm/page-version';
import { logEvent } from '@/app-layer/events/audit';
import { assertCanReadPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { ElectricalDesignSettingsRepository } from '@/app-layer/repositories/pm/ElectricalDesignSettingsRepository';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import type { PageRow } from '@/app-layer/repositories/pm/PageRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { canvasFilename, type CanvasExport } from '@/lib/pm/canvas/export-record';
import { canvasContentRecords } from '@/lib/pm/canvas/restore';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import { storedDocumentOf } from '@/lib/pm/canvas/text-document';
import { runInPmContext } from '@/lib/pm/db-context';
import { pageToMarkdown, type PageJsonNode } from '@/lib/pm/pages/markdown';
import { packUnderlaysOf, planPackUnderlays } from '@/lib/pm/electrical/pack';
import type { ElectricalPackPrintData, PagePrintData } from '@/lib/pm/pages/types';

import { readPackFiles, underlayFileOf } from './electrical-pack';
import { loadReadablePage } from './page';
import { pageTextLabels, resolvePageReferences } from './page-references';

const FILE_NAME_MAX = 80;

/**
 * The file's name: the title in plain letters. The download header carries
 * ASCII only (`lib/http/content-disposition.ts`), so a title in another
 * alphabet gives `page.md` instead of a row of underscores.
 */
export function markdownFilename(title: string): string {
    const plain = title.normalize('NFKD').replace(/\p{M}+/gu, '');
    if (/[^\P{L}A-Za-z]/u.test(plain)) return 'page.md';
    const base = plain.replace(/[^A-Za-z0-9 _-]+/g, '').replace(/\s+/g, ' ').trim().slice(0, FILE_NAME_MAX).trim();
    return `${base || 'page'}.md`;
}

const EXPORTED_AS = {
    md: 'Exported the page as Markdown',
    print: 'Opened the page to print',
    pack: "Opened the drawing's documentation pack to print",
    png: 'Exported the canvas as a PNG image',
    svg: 'Exported the canvas as an SVG image',
    csv: "Exported one of the drawing's tables as CSV",
} as const;

function recordExport(db: PrismaTx, ctx: RequestContext, pageId: string, format: keyof typeof EXPORTED_AS, more: Record<string, string> = {}): Promise<void> {
    return logEvent(db, ctx, {
        action: 'PAGE_EXPORTED',
        entityType: 'Page',
        entityId: pageId,
        details: EXPORTED_AS[format],
        detailsJson: { category: 'data_lifecycle', operation: 'exported', recordCount: 1, model: 'Page', reason: format },
        metadata: { format, ...more },
    });
}

/** The page and its stored document, read as the caller and recorded as read out. */
async function readOut(db: PrismaTx, ctx: RequestContext, pageId: string, formatOf: (page: PageRow) => 'md' | 'print' | 'pack'): Promise<{ page: PageRow; content: Record<string, unknown> | null; contentJson: string | null }> {
    const { page } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
    const stored = await PageContentRepository.readProjection(db, ctx, page.id);
    const contentJson = stored?.contentJson ?? null;
    await recordExport(db, ctx, page.id, formatOf(page));
    return { page, content: storedDocumentOf(page.kind, contentJson), contentJson };
}

/** A stored canvas's records, each through the canvas schema. */
const storedRecords = (contentJson: string | null): CanvasRecord[] => (contentJson === null ? [] : [...(canvasContentRecords(contentJson)?.values() ?? [])]);

export async function exportPageMarkdown(ctx: RequestContext, pageId: string, locale: string): Promise<{ filename: string; body: string }> {
    await assertCanReadPages(ctx, pageId);
    const labels = await pageTextLabels(locale);
    return runInPmContext(ctx, async (db) => {
        const { page, content } = await readOut(db, ctx, pageId, () => 'md');
        const doc = (content ?? JSON.parse(EMPTY_PAGE_CONTENT_JSON)) as PageJsonNode;
        return { filename: markdownFilename(page.title), body: pageToMarkdown(doc, await resolvePageReferences(db, ctx, doc), labels, page.title) };
    });
}

/** `pack`: an electrical design as its documentation pack; any other page prints as it would without it. */
export async function printPage(ctx: RequestContext, pageId: string, { pack = false }: { pack?: boolean } = {}): Promise<PagePrintData> {
    await assertCanReadPages(ctx, pageId);
    return runInPmContext(ctx, async (db) => {
        const offered = await ElectricalDesignSettingsRepository.enabled(db, ctx);
        const isDesign = (page: PageRow) => offered && page.canvasKind === 'ELECTRICAL_DESIGN';
        const { page, content, contentJson } = await readOut(db, ctx, pageId, (found) => (pack && isDesign(found) ? 'pack' : 'print'));
        const records = isDesign(page) ? storedRecords(contentJson) : null;
        const electrical = records && { records, pack: pack ? await packOf(db, ctx, page.id, records) : null };
        return { id: page.id, title: page.title, content, contentUpdatedAt: page.contentUpdatedAt?.toISOString() ?? null, electrical };
    });
}

/** The canvas's files as the pack prints them: the browser draws every underlay it may. */
async function packOf(db: PrismaTx, ctx: RequestContext, pageId: string, records: readonly CanvasRecord[]): Promise<ElectricalPackPrintData> {
    const { datasheets, underlayRows } = await readPackFiles(db, ctx, pageId, records);
    return { datasheets, underlays: planPackUnderlays(packUnderlaysOf(records), new Map([...underlayRows].map(([id, row]) => [id, underlayFileOf(row)]))) };
}

export async function recordCanvasExport(ctx: RequestContext, pageId: string, { format, scope }: CanvasExport): Promise<{ filename: string }> {
    await assertCanReadPages(ctx, pageId);
    return runInPmContext(ctx, async (db) => {
        const { page } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
        if (page.kind !== 'CANVAS') throw badRequest('Only a canvas is exported as an image.', { reason: 'NOT_A_CANVAS' });
        if (format === 'csv' && page.canvasKind !== 'ELECTRICAL_DESIGN') throw badRequest('Only an electrical design has tables.', { reason: 'NOT_AN_ELECTRICAL_DESIGN' });
        await recordExport(db, ctx, page.id, format, { scope });
        return { filename: canvasFilename(page.title, format) };
    });
}
