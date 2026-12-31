/**
 * One picture of a page shown to anyone with a link (Islestone module 8.4e). No session:
 * the token in the address opens it, as it opens the page
 * (`PUBLIC_API_REGEXES` in `src/lib/auth/guard.ts`; metered at the edge). Every address
 * that shows nothing, and every picture that does not stand in the page's text now, is one
 * 404 with no reason in it.
 *
 * The bytes are the picture's preview copy, streamed by the application: never a redirect,
 * whose address would name the workspace, and never the file's name.
 */
import { Readable } from 'node:stream';

import type { NextRequest } from 'next/server';

import { openPublicPicture } from '@/app-layer/usecases/pm/public-link-read';
import { withApiErrorHandling } from '@/lib/errors/api';
import { notFound } from '@/lib/errors/types';
import { SERVED_FILE_CSP } from '@/lib/pm/files/http';

export const dynamic = 'force-dynamic';

export const GET = withApiErrorHandling(async (_req: NextRequest, { params }: { params: Promise<{ token: string; ref: string }> }) => {
    const { token, ref } = await params;
    const picture = await openPublicPicture(token, ref);
    if (!picture) throw notFound();
    return new Response(Readable.toWeb(picture.body) as ReadableStream<Uint8Array>, {
        headers: {
            'Content-Type': picture.contentType,
            'Content-Disposition': 'inline',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': SERVED_FILE_CSP,
            'Cross-Origin-Resource-Policy': 'same-origin',
            'Cache-Control': 'private, no-store',
            'Referrer-Policy': 'no-referrer',
            'X-Robots-Tag': 'noindex, nofollow, noarchive',
        },
    });
});
