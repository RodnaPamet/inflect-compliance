/**
 * An available image's derived copies (Islestone module A31b; Islestone's
 * `file-thumbnail.ts`, sub-phase 4.4b, same licensor; its owner decisions 458
 * and 459), run by the `pm-file-thumbnail` job as the workspace's system user:
 *
 *   - the thumbnail: the first frame, at most 480 px on its long side, WebP;
 *   - the preview copy: at most 2,560 px, in the original's format;
 *
 * both rotated by their orientation, with every metadata field dropped (sharp
 * writes none unless asked), then their keys and the image's size written once
 * on the file. The original is never shown as a preview: a photograph's place
 * and time stay in the file a person chooses to download. An image that cannot
 * be read ends with no copies and is still downloaded.
 */
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import type { RequestContext } from '@/app-layer/types';
import { internal } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { previewKindOf } from '@/lib/pm/files/attachments';
import { assertPmFileKey, derivedKey } from '@/lib/pm/files/keys';
import { providerOf } from '@/lib/pm/files/storage';

export const THUMBNAIL_EDGE_PX = 480;
export const PREVIEW_EDGE_PX = 2560;
/** An image above this many pixels is refused before it is decoded (a decompression bomb). */
export const MAX_INPUT_PIXELS = 100_000_000;

export type FileThumbnailOutcome = 'MADE' | 'NOT_FOUND' | 'NOT_AN_IMAGE' | 'DONE_ALREADY' | 'UNREADABLE' | 'GONE';

const FORMATS: Readonly<Record<string, 'png' | 'jpeg' | 'gif' | 'webp'>> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** The object's bytes, never more than its row says. */
async function readAll(body: AsyncIterable<Uint8Array>, maxBytes: number): Promise<Buffer> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of body) {
        total += chunk.length;
        if (total > maxBytes) throw internal('The stored object is larger than its row');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

interface DerivedCopies {
    thumbnail: Buffer;
    preview: Buffer;
    width: number;
    height: number;
}

/** The two copies, or null when the image cannot be read. */
async function copiesOf(bytes: Buffer, format: 'png' | 'jpeg' | 'gif' | 'webp'): Promise<DerivedCopies | null> {
    // Loaded here, so only the worker that runs this job holds the library.
    const { default: sharp } = await import('sharp');
    const at = (edge: number) => sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, animated: false, failOn: 'error' }).rotate().resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true });
    try {
        const thumbnail = await at(THUMBNAIL_EDGE_PX).webp({ quality: 80 }).toBuffer();
        const preview = await at(PREVIEW_EDGE_PX).toFormat(format).toBuffer({ resolveWithObject: true });
        return { thumbnail, preview: preview.data, width: preview.info.width, height: preview.info.height };
    } catch (err) {
        logger.info('file thumbnail: the image could not be read', { component: 'pm-files', error: err instanceof Error ? err.name : 'unknown' });
        return null;
    }
}

export async function makeFileThumbnail(ctx: RequestContext, storedFileId: string): Promise<FileThumbnailOutcome> {
    const file = await runInPmReadContext(ctx, (db) => FileRepository.file(db, ctx, storedFileId));
    if (!file?.storageKey) return 'NOT_FOUND';
    const format = previewKindOf(file.contentType) === 'image' ? FORMATS[file.contentType ?? ''] : undefined;
    if (file.check !== 'CLEAN' || !format) return 'NOT_AN_IMAGE';
    if (file.thumbnailKey) return 'DONE_ALREADY';

    assertPmFileKey(file.storageKey, ctx.tenantId);
    const store = providerOf(file.provider);
    const copies = await copiesOf(await readAll(store.readStream(file.storageKey), Number(file.byteCount)), format);
    if (!copies) return 'UNREADABLE';

    const at = { tenantId: ctx.tenantId, storedFileId, createdAt: file.createdAt };
    const thumbnailKey = derivedKey(at, 'thumbnail');
    const previewKey = derivedKey(at, 'preview');
    // Never served from their own type either: the read route names it.
    const stored = { mimeType: 'application/octet-stream' };
    await store.write(thumbnailKey, copies.thumbnail, { ...stored, maxSizeBytes: copies.thumbnail.length });
    await store.write(previewKey, copies.preview, { ...stored, maxSizeBytes: copies.preview.length });
    const named = await runInPmContext(ctx, (db) => FileRepository.setDerived(db, ctx, storedFileId, file.provider, { thumbnailKey, previewKey, imageWidth: copies.width, imageHeight: copies.height }));
    if (named === 1) return 'MADE';
    // Another run named the same two keys first, or these objects are nobody's:
    // the file was deleted meanwhile, or its row now names the bucket.
    const still = await runInPmReadContext(ctx, (db) => FileRepository.file(db, ctx, storedFileId));
    const moved = still !== null && still.provider !== file.provider;
    if (!still || moved) {
        await store.delete(thumbnailKey);
        await store.delete(previewKey);
    }
    // A row moves once, so this makes them again at most once.
    return moved ? makeFileThumbnail(ctx, storedFileId) : 'GONE';
}

/** Queue one available image's copies. Never throws: without them the file is still downloaded. */
export async function queueFileThumbnail(tenantId: string, storedFileId: string): Promise<void> {
    try {
        const { enqueue } = await import('@/app-layer/jobs/queue');
        await enqueue('pm-file-thumbnail', { tenantId, storedFileId });
    } catch (err) {
        logger.warn('a file thumbnail could not be queued; the file is shown without one', { component: 'pm-files', storedFileId, err: err instanceof Error ? err : new Error(String(err)) });
    }
}
