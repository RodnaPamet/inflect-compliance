/**
 * Filing a PDF the module made itself (Islestone modules A32f and A34j; Islestone's
 * `usecases/checklist-record-pdf.ts` and `usecases/electrical-pack-pdf-render.ts`,
 * sub-phases 4.5c and 4.6g, same licensor; its ADR 0017): a completed checklist
 * record's on the record, and an electrical design's documentation pack's on its
 * canvas.
 *
 * In one transaction, under the workspace's file counter: what the caller decides
 * there (whether it is still due, what it replaces), an upload reserved past the
 * workspace's own limits and counted, the staged bytes moved under its id, its
 * pending file and its attachment. The file check then takes it like any upload:
 * nothing here calls it clean. A transaction that fails, or files nothing, leaves no
 * bytes on the staging volume.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { FileStore } from '@prisma/client';

import { FileRepository, type FileParent, type FilePlace } from '@/app-layer/repositories/pm/FileRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { runInPmContext } from '@/lib/pm/db-context';
import { fileCeilings, stagedUploadPath, uploadStagingRoot } from '@/lib/pm/files/config';
import { reserveGenerated } from '@/lib/pm/files/limits';

import { cleanFileName, makeFileInTx, UPLOAD_LIFETIME_MS } from './file-upload';

export interface GeneratedFile {
    parent: Extract<FileParent['parent'], 'CHECKLIST_RECORD' | 'PAGE'>;
    place: FilePlace;
    fileName: string;
    /** The live PDF this one takes the place of, removed first. */
    replacedId: string | null;
    at: Date;
}
export interface FiledGenerated {
    uploadId: string;
    attachmentId: string;
    storedFileId: string;
}

async function removeQuietly(file: string): Promise<void> {
    await unlink(file).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') logger.warn('a staged PDF was not deleted', { component: 'pm-files', code: err.code });
    });
}

/** Run `decide` under the workspace's counter; it files the bytes by calling `file`, at most once, or answers without. */
export async function fileGeneratedPdf<T>(ctx: RequestContext, store: FileStore, body: Buffer, decide: (db: PrismaTx, file: (what: GeneratedFile) => Promise<FiledGenerated>) => Promise<T>): Promise<T> {
    await mkdir(uploadStagingRoot(), { recursive: true, mode: 0o700 });
    const temporary = path.join(uploadStagingRoot(), `pdf-${randomUUID()}`);
    // Where the bytes went inside the transaction, so one that fails leaves none.
    let staged = null as string | null;
    try {
        await writeFile(temporary, body, { mode: 0o600 });
        const answer = await runInPmContext(ctx, async (db) => {
            const usage = await FileRepository.lockUsage(db, ctx);
            return decide(db, async ({ parent, place, fileName, replacedId, at }) => {
                if (replacedId !== null) await FileRepository.softDeleteAttachments(db, ctx, place, { id: replacedId }, at);
                const reserved = reserveGenerated(usage, fileCeilings(), BigInt(body.length));
                // The ceiling is the most the malware check takes: a longer PDF could never be found clean.
                if (!reserved.ok) throw internal("A PDF is larger than this deployment's file ceiling");
                await FileRepository.setUsage(db, ctx, reserved.usage);
                const upload = await FileRepository.createUpload(db, ctx, {
                    parent,
                    placement: 'GENERATED',
                    ...place,
                    commentId: null,
                    uploadedByUserId: ctx.userId,
                    fileName: cleanFileName(fileName),
                    byteCount: BigInt(body.length),
                    expiresAt: new Date(at.getTime() + UPLOAD_LIFETIME_MS),
                    completedAt: at,
                });
                staged = stagedUploadPath(upload.id);
                await rename(temporary, staged);
                const made = await makeFileInTx(db, ctx, upload, store, at);
                if (!made?.attachmentId) throw internal('A PDF was not attached');
                return { uploadId: upload.id, attachmentId: made.attachmentId, storedFileId: made.file.id };
            });
        });
        if (staged === null) await removeQuietly(temporary);
        return answer;
    } catch (err) {
        await removeQuietly(temporary);
        if (staged) await removeQuietly(staged);
        throw err;
    }
}
