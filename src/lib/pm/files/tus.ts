/**
 * The tus server behind the upload routes (Islestone module A31a; Islestone's
 * `src/lib/files/tus.ts`, sub-phase 4.4b, same licensor; its ADR 0017 and owner
 * decision 453).
 *
 * `@tus/server` with `@tus/file-store` on the staging volume
 * (`uploadStagingRoot()`: the bytes at `<root>/<uploadId>`, which the file
 * check reads, and tus's own `<uploadId>.json`), one per process, driven by the
 * routes through `handleWeb`. What tus decides is only the protocol: the routes
 * decide who may upload and to what before they hand it a request.
 *
 *   - The id is never tus's: a creation's id is the `FileUpload` row's,
 *     reserved by `startUpload` before the request reaches tus.
 *   - The finish (`onUploadFinish`) calls the route's finisher for that request.
 *   - The `Location` is relative to the request's own path, so the workspace
 *     slug in it is the request's; CORS answers the app's own origin only.
 *   - A deferred length is refused (the reservation needs the size), and a
 *     finished upload is never terminated.
 *   - A request naming another method in `X-HTTP-Method-Override` is refused
 *     before tus reads it. tus obeys that header (since 2.4.9), and the routes
 *     decide by the request's own method: a `HEAD` or `PATCH` could else drop
 *     the staged bytes as a `DELETE`, their reservation kept, or read finished
 *     ones back, unchecked, as a `GET`.
 *
 * Both packages are ESM only, so they are imported when the first upload comes.
 */
import type { Server } from '@tus/server';

import { env } from '@/env';
import { badRequest } from '@/lib/errors/types';

import { ATTACHMENT_ID_HEADER } from './attachments';
import { fileCeilings, uploadStagingRoot } from './config';

/** What to do when the bytes are complete; answers the attachment the finish made, if it made one. */
type Finisher = () => Promise<{ attachmentId: string | null } | void>;

/** The header by which a request asks tus to treat it as another method. */
const METHOD_OVERRIDE_HEADER = 'x-http-method-override';

/** A creation's id (the `FileUpload` row's), by its request. */
const namedIds = new WeakMap<Request, string>();
/** What to do when this request's bytes are complete. */
const finishers = new WeakMap<Request, Finisher>();

let server: Promise<Server> | null = null;

function appOrigin(): string | null {
    try {
        return env.APP_URL ? new URL(env.APP_URL).origin : null;
    } catch {
        return null;
    }
}

async function makeServer(): Promise<Server> {
    const [{ Server: TusServer }, { FileStore }] = await Promise.all([import('@tus/server'), import('@tus/file-store')]);
    const origin = appOrigin();
    return new TusServer({
        path: '/uploads',
        datastore: new FileStore({ directory: uploadStagingRoot() }),
        maxSize: Number(fileCeilings().maxFileBytes),
        allowedOrigins: (o: string) => origin !== null && o === origin,
        disableTerminationForFinishedUploads: true,
        generateUrl: (req, { id }) => `${new URL(req.url).pathname.replace(/\/+$/, '')}/${encodeURIComponent(id)}`,
        namingFunction: (req) => {
            const id = namedIds.get(req as unknown as Request);
            if (!id) throw { status_code: 400, body: 'An upload must be started through the upload route.\n' };
            return id;
        },
        onUploadFinish: async (req) => {
            const finished = await finishers.get(req as unknown as Request)?.();
            // The attachment's id, for a client that shows it at once. An id only.
            return finished?.attachmentId ? { headers: { [ATTACHMENT_ID_HEADER]: finished.attachmentId } } : {};
        },
    });
}

async function handle(req: Request): Promise<Response> {
    if (req.headers.has(METHOD_OVERRIDE_HEADER)) {
        throw badRequest('An upload request uses its own method, never one named in a header.', { reason: 'UPLOAD_HEADERS_INVALID' });
    }
    server ??= makeServer();
    const tus = await server.catch((err: unknown) => {
        // A server that could not be made is made again by the next request.
        server = null;
        throw err;
    });
    return tus.handleWeb(req as Parameters<Server['handleWeb']>[0]);
}

/** A tus creation, its row already reserved: tus writes the staged file under `uploadId`. */
export async function handleTusCreation(req: Request, uploadId: string, onFinish: Finisher): Promise<Response> {
    namedIds.set(req, uploadId);
    finishers.set(req, onFinish);
    return handle(req);
}

/** A tus `HEAD` or `PATCH` on an upload the route has already found to be the caller's. */
export async function handleTusRequest(req: Request, onFinish: Finisher): Promise<Response> {
    finishers.set(req, onFinish);
    return handle(req);
}

/** The creation's headers the route reads before tus does: the length and the metadata. */
export interface TusCreation {
    byteCount: bigint;
    metadata: Record<string, string>;
}

/** Parse `Upload-Length` and `Upload-Metadata`; `null` when either is missing or malformed, or another method is named, so nothing is reserved for it. */
export function parseTusCreation(headers: Headers): TusCreation | null {
    if (headers.has(METHOD_OVERRIDE_HEADER)) return null;
    const length = headers.get('upload-length');
    if (!length || !/^\d{1,15}$/.test(length)) return null;
    const metadata = new Map<string, string>();
    for (const pair of (headers.get('upload-metadata') ?? '').split(',')) {
        const trimmed = pair.trim();
        if (!trimmed) continue;
        const [key, value = '', extra] = trimmed.split(' ');
        if (!key || extra !== undefined || !/^[A-Za-z0-9_-]{1,64}$/.test(key) || metadata.has(key)) return null;
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length > 4096) return null;
        metadata.set(key, Buffer.from(value, 'base64').toString('utf8'));
    }
    return { byteCount: BigInt(length), metadata: Object.fromEntries(metadata) };
}

/** For tests: forget the server so a changed environment is read again. */
export function resetTusServerForTests(): void {
    server = null;
}
