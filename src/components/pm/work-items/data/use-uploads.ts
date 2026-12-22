'use client';

/**
 * Uploads on their way (Islestone modules A31c, A32c and A32e; Islestone's
 * `use-uploads.ts`, sub-phases 4.4b and 4.4c, same licensor; its owner decision 453): Uppy's headless core
 * with its tus plugin, loaded the first time a person chooses a file, so
 * neither is in a page's first load. One Uppy per section (an item's or a page's
 * files, a check's evidence, a comment being written); Uppy draws nothing, the section draws its rows from
 * {@link UploadingFile}.
 *
 *   - The start goes to `POST …/pm/uploads`, or to a page's or a check's own, with the metadata the route reads
 *     and nothing else Uppy would add; the chunks follow the `Location` the
 *     server answered.
 *   - Chunks of {@link UPLOAD_CHUNK_BYTES}, retried after
 *     {@link UPLOAD_RETRY_DELAYS_MS}; a refusal the server meant is never sent
 *     again, and its own sentence, in the reader's language, is what is shown.
 *   - A finished item's file is attached by then; a comment's is bound when the
 *     comment is posted (`uploadIds`).
 *   - {@link uploadPageImage}: one image for a page's text or canvas (A32h), answered
 *     by the attachment the server says it made.
 *   - Stopping a file is tus's DELETE of the upload, which returns the bytes it
 *     had reserved. Leaving the section stops every file still on its way.
 */
import type { Body, Meta, Uppy } from '@uppy/core';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { recordResultPath } from '@/lib/pm/checklists/record-types';
import { ATTACHMENT_ID_HEADER, UPLOAD_CHUNK_BYTES, UPLOAD_RETRY_DELAYS_MS, type PageUploadTarget } from '@/lib/pm/files/attachments';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** One file the person chose, as the section shows it. */
export interface UploadingFile {
    /** Uppy's id for the file, not the upload's. */
    id: string;
    name: string;
    byteCount: number;
    /** 0 to 1. */
    progress: number;
    status: 'uploading' | 'done' | 'failed';
    /** The upload's id once it finished: a comment binds it. */
    uploadId: string | null;
    error: string | null;
}

/** What the files go to: an item, a page, the comment being written on either, or a check's result. */
export type UploadPlace = { workItemId: string; parent: 'WORK_ITEM' | 'COMMENT' } | { pageId: string; target: PageUploadTarget } | { recordId: string; checkId: string };

/** The start route of a place, and the metadata it reads beside the file's name. */
function startOf(place: UploadPlace): { path: string; meta: Record<string, string> } {
    if ('pageId' in place) return { path: `/pm/pages/${encodeURIComponent(place.pageId)}/uploads`, meta: { target: place.target } };
    if ('recordId' in place) return { path: `${recordResultPath(place.recordId, place.checkId)}/uploads`, meta: {} };
    return { path: '/pm/uploads', meta: { parent: place.parent, workItemId: place.workItemId } };
}

/** What the server refused, read from tus's error; `null` when no answer came. */
export function refusalOf(error: unknown): { status: number; message: string | null } | null {
    const response = (error as { originalResponse?: { getStatus?: () => number; getBody?: () => string } | null } | null)?.originalResponse;
    if (!response?.getStatus) return null;
    let message: string | null = null;
    try {
        const body = JSON.parse(response.getBody?.() ?? '') as { error?: { message?: unknown } };
        if (typeof body.error?.message === 'string' && body.error.message.trim() !== '') message = body.error.message;
    } catch {
        // tus, and a proxy in front of it, answer some refusals in plain text.
    }
    return { status: response.getStatus(), message };
}

/** The upload's id: the last segment of the `Location` the server answered. */
export function uploadIdOf(uploadUrl: string | undefined): string | null {
    const last = uploadUrl?.split('?')[0]?.replace(/\/+$/, '').split('/').pop();
    return last ? decodeURIComponent(last) : null;
}

/**
 * Whether tus tries a failed request again: no answer, a lock, a limit, the
 * server's own failure, or an offset to settle (tus's own 409, which carries no
 * sentence). A 409 with one is this product's refusal: attachments are off, or
 * the item holds as many files as it may.
 */
export function shouldRetry(refusal: { status: number; message: string | null } | null): boolean {
    if (refusal === null) return true;
    const { status, message } = refusal;
    return status === 423 || status === 429 || status >= 500 || (status === 409 && message === null);
}

/** Uppy as this file uses it. */
type TusUppy = Uppy<Meta, Body>;

/** Uppy with its tus plugin for a start route, both loaded now. `onAttached` hears each attachment the server says an upload made. */
async function createUppy(apiUrl: (path: string) => string, start: ReturnType<typeof startOf>, onAttached?: (attachmentId: string) => void): Promise<TusUppy> {
    const [{ default: UppyCore }, { default: Tus }] = await Promise.all([import('@uppy/core'), import('@uppy/tus')]);
    const uppy = new UppyCore<Meta, Body>({ autoProceed: true, allowMultipleUploadBatches: true, meta: start.meta });
    uppy.use(Tus, {
        endpoint: apiUrl(start.path),
        chunkSize: UPLOAD_CHUNK_BYTES,
        retryDelays: [...UPLOAD_RETRY_DELAYS_MS],
        // What the route reads; never Uppy's own `name`, `type` or a relative path.
        allowedMetaFields: ['filename', ...Object.keys(start.meta)],
        removeFingerprintOnSuccess: true,
        onShouldRetry: (err) => shouldRetry(refusalOf(err)),
        onAfterResponse: (_req, res) => {
            const id = res.getHeader(ATTACHMENT_ID_HEADER);
            if (id) onAttached?.(id);
        },
    });
    return uppy;
}

const fileForUppy = (file: File) => ({ name: file.name || 'image', type: file.type || 'application/octet-stream', data: file, meta: { filename: file.name || 'image' } });

/** Upload one image for a page's text or canvas; the attachment's id once its last byte arrived. It is checked after that. Rejects with tus's error. */
export async function uploadPageImage(apiUrl: (path: string) => string, pageId: string, file: File): Promise<string> {
    let attachmentId: string | null = null as string | null;
    const uppy = await createUppy(apiUrl, startOf({ pageId, target: 'EMBEDDED' }), (id) => {
        attachmentId = id;
    });
    try {
        return await new Promise<string>((resolve, reject) => {
            uppy.on('upload-success', () => (attachmentId === null ? reject(new Error('The upload made no attachment')) : resolve(attachmentId)));
            uppy.on('upload-error', (_file, error) => reject(error));
            uppy.addFile(fileForUppy(file));
        });
    } finally {
        uppy.destroy();
    }
}

/** `onUploaded`: a file finished, an item's, a page's or a check's own attached by now; its caller reads the list again, then forgets the finished rows (`clearDone`). */
export function useUploads(place: UploadPlace, onUploaded?: (clearDone: () => void) => void) {
    const t = useTranslations('modules.pm.workItems.attachments');
    const apiUrl = useTenantApiUrl();
    const [files, setFiles] = useState<UploadingFile[]>([]);
    const uppyRef = useRef<TusUppy | null>(null);
    const loading = useRef<Promise<TusUppy> | null>(null);
    const gone = useRef(false);
    // Read once, when Uppy is made: a section is one place's for as long as it is mounted.
    const start = useRef(startOf(place));

    const patch = useCallback((id: string, change: Partial<UploadingFile>) => {
        setFiles((current) => current.map((f) => (f.id === id ? { ...f, ...change } : f)));
    }, []);
    const errorText = (error: unknown): string => {
        const refusal = refusalOf(error);
        return refusal?.message ?? (refusal?.status === 413 ? t('tooLarge') : t('uploadFailed'));
    };
    // What Uppy's events and a later call read: the latest render's, though Uppy is made once.
    const latest = useRef({ onUploaded, errorText, files });
    useEffect(() => {
        latest.current = { onUploaded, errorText, files };
    });

    /** Forget the finished files: the list shows them now, or a comment was posted with them. */
    const clearDone = useCallback(() => {
        const done = new Set(latest.current.files.filter((f) => f.status === 'done').map((f) => f.id));
        for (const id of done) if (uppyRef.current?.getFile(id)) uppyRef.current.removeFile(id);
        setFiles((current) => current.filter((f) => !done.has(f.id)));
    }, []);

    const load = useCallback((): Promise<TusUppy> => {
        loading.current ??= (async () => {
            const uppy = await createUppy(apiUrl, start.current);
            uppy.on('upload-progress', (file, progress) => {
                if (file && progress.bytesTotal) patch(file.id, { progress: Math.min(1, (progress.bytesUploaded || 0) / progress.bytesTotal) });
            });
            uppy.on('upload-success', (file, response) => {
                if (!file) return;
                patch(file.id, { status: 'done', progress: 1, uploadId: uploadIdOf(response.uploadURL) });
                latest.current.onUploaded?.(clearDone);
            });
            uppy.on('upload-error', (file, error) => {
                if (file) patch(file.id, { status: 'failed', error: latest.current.errorText(error) });
            });
            uppyRef.current = uppy;
            return uppy;
        })().catch((err: unknown) => {
            // The next choice tries the download of the client again.
            loading.current = null;
            throw err;
        });
        return loading.current;
    }, [apiUrl, clearDone, patch]);

    useEffect(() => {
        gone.current = false;
        return () => {
            gone.current = true;
            uppyRef.current?.destroy();
            uppyRef.current = null;
            loading.current = null;
        };
    }, []);

    /** Start uploading the chosen files. */
    const add = useCallback(
        async (chosen: readonly File[]) => {
            if (chosen.length === 0) return;
            const row = (file: File, over: Partial<UploadingFile>): UploadingFile => ({ id: '', name: file.name, byteCount: file.size, progress: 0, status: 'uploading', uploadId: null, error: null, ...over });
            let uppy: TusUppy;
            try {
                uppy = await load();
            } catch {
                setFiles((current) => [...current, ...chosen.map((file, i) => row(file, { id: `unsent-${current.length + i}-${file.name}`, status: 'failed', error: t('uploadFailed') }))]);
                return;
            }
            // The section closed while the client was on its way.
            if (gone.current) return uppy.destroy();
            const rows: UploadingFile[] = [];
            for (const file of chosen) {
                try {
                    rows.push(row(file, { id: uppy.addFile(fileForUppy(file)) }));
                } catch {
                    // Uppy refuses a file it already holds: that one is listed.
                }
            }
            setFiles((current) => [...current, ...rows]);
        },
        [load, t],
    );

    /** Stop a file on its way, or forget a finished or failed one. */
    const dismiss = useCallback((id: string) => {
        if (uppyRef.current?.getFile(id)) uppyRef.current.removeFile(id);
        setFiles((current) => current.filter((f) => f.id !== id));
    }, []);

    return useMemo(
        () => ({
            files,
            add,
            dismiss,
            busy: files.some((f) => f.status === 'uploading'),
            finishedUploadIds: files.flatMap((f) => (f.status === 'done' && f.uploadId ? [f.uploadId] : [])),
        }),
        [files, add, dismiss],
    );
}
