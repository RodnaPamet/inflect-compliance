/**
 * What an electrical design's documentation pack reads beside the drawing
 * (Islestone module A34h; Islestone's `usecases/electrical-pack-pdf.ts` and
 * `page-version.ts`, sub-phase 4.6g, same licensor; its owner decisions 408 and
 * 593): the canvas's listed files, which are its datasheets, and the files its
 * underlays name. One read for its print view and its PDF. The caller has shown
 * that the reader may read the canvas.
 */
import { FileRepository, type PackFileRow } from '@/app-layer/repositories/pm/FileRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import { packUnderlaysOf, type PackDatasheet, type PackUnderlayFile } from '@/lib/pm/electrical/pack';
import { servableRefusal } from '@/lib/pm/files/servable';

function datasheetOf({ storedFile: f }: PackFileRow): PackDatasheet {
    const refusal = servableRefusal(f);
    return { name: f.fileName, bytes: Number(f.byteCount), sha256: f.sha256, state: refusal === null ? 'available' : refusal === 'FILE_CHECKING' ? 'checking' : 'held' };
}

/** An underlay's file as the pack decides on it. */
export function underlayFileOf({ storedFile: f }: PackFileRow): PackUnderlayFile {
    return { name: f.fileName, sha256: f.sha256, check: f.check, allowed: f.allowedAt !== null, preview: f.previewKey !== null };
}

export interface PackFiles {
    datasheets: PackDatasheet[];
    /** The underlays' files, by attachment id. */
    underlayRows: Map<string, PackFileRow>;
}

export async function readPackFiles(db: PrismaTx, ctx: RequestContext, pageId: string, records: readonly CanvasRecord[]): Promise<PackFiles> {
    const named = [...new Set(packUnderlaysOf(records).flatMap((u) => u.attachmentId ?? []))];
    const datasheets = (await FileRepository.packFilesOfPage(db, ctx, pageId)).map(datasheetOf);
    const rows = await FileRepository.underlayFilesOfPage(db, ctx, pageId, named);
    return { datasheets, underlayRows: new Map(rows.map((r) => [r.id, r])) };
}
