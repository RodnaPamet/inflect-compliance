/**
 * The HTTP edges of uploads and of reading a file (Islestone modules A31a and
 * A31b; Islestone's `src/lib/files/http.ts`, sub-phase 4.4b, same licensor).
 *
 *   - {@link whenPmFilesOpen}: the deployment's switch as a 404 in front of
 *     every file route.
 *   - {@link refuseCrossSite}: an upload is a same-origin act; a request the
 *     browser marks cross-site is refused before anything is read.
 *   - {@link sessionUserId}: the rate-limit key of the upload tiers, per member.
 *   - {@link fileResponse}: the bytes the app streams itself, with the headers
 *     that keep a file from running as a page; {@link fileReadResponse} answers
 *     a read with them or with the redirect to a download's link.
 */
import { Readable } from 'node:stream';

import { NextResponse, type NextRequest } from 'next/server';

import { env } from '@/env';
import { AppError, notFound } from '@/lib/errors/types';
import { contentDispositionHeaderWithLetters } from '@/lib/http/content-disposition';

import { isPmFilesOpen } from './config';

/** Closed (`PM_FILES`), a file route answers 404, before its permission check. */
export function whenPmFilesOpen<A extends unknown[]>(handler: (req: NextRequest, ...rest: A) => Promise<Response>) {
    return async (req: NextRequest, ...rest: A): Promise<Response> => {
        if (!isPmFilesOpen()) throw notFound();
        return handler(req, ...rest);
    };
}

/** A request the browser says came from another site: 403 `CROSS_SITE_REFUSED`. */
export function refuseCrossSite(req: Request): void {
    if (req.headers.get('sec-fetch-site') === 'cross-site') {
        throw new AppError('Requests from other sites are refused.', 'CROSS_SITE_REFUSED', 403);
    }
}

/** The signed-in person's id, read from the session's own cookie, for a per-member rate-limit key. */
export async function sessionUserId(req: NextRequest): Promise<string | null> {
    const { getToken } = await import('next-auth/jwt');
    const token = await getToken({ req, secret: env.AUTH_SECRET });
    return typeof token?.sub === 'string' ? token.sub : null;
}

/** What a served file may do when a browser opens it on its own: nothing. */
export const SERVED_FILE_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox";

/** A file the app streams: a preview or thumbnail (`inline`), or the local store's download. */
export interface StreamedFile {
    body: Readable;
    contentType: string;
    /** Null when the row does not hold it (a derived copy's). */
    byteCount: number | null;
    fileName: string;
    disposition: 'attachment' | 'inline';
}

export function fileResponse(file: StreamedFile): Response {
    const headers = new Headers({
        'Content-Type': file.contentType,
        'Content-Disposition': contentDispositionHeaderWithLetters(file.fileName, file.disposition),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': SERVED_FILE_CSP,
        'Cross-Origin-Resource-Policy': 'same-origin',
        // A preview is asked for at each opening of its item; a download never lives in a cache.
        'Cache-Control': file.disposition === 'inline' ? 'private, max-age=300' : 'private, no-store',
    });
    if (file.byteCount !== null) headers.set('Content-Length', String(file.byteCount));
    return new Response(Readable.toWeb(file.body) as ReadableStream<Uint8Array>, { status: 200, headers });
}

/** What a read of a file comes to: the store's own link, a token for the local store's route, or bytes to stream. */
export type FileRead = { kind: 'link'; url: string } | { kind: 'token'; token: string } | ({ kind: 'stream' } & StreamedFile);

/** A read's answer: its bytes, or a redirect to its link (`contentPath` is the local store's route, which takes the token). */
export function fileReadResponse(read: FileRead, contentPath: string): Response {
    if (read.kind === 'stream') return fileResponse(read);
    const location = read.kind === 'link' ? read.url : `${contentPath}?token=${encodeURIComponent(read.token)}`;
    // The link holds a credential: kept in no cache, and sent on to nobody as a referrer.
    return new NextResponse(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}
