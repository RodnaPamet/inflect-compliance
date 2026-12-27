/**
 * The HTTP response for a file a usecase has already gated and opened: a 302
 * to a presigned URL (S3), or the bytes streamed through the server (local).
 * Every download of a stored evidence file or evidence request file answers
 * through it.
 */
import { NextResponse } from 'next/server';
import { Readable } from 'node:stream';
import { contentDispositionHeaderWithLetters } from './content-disposition';

export type ServedFile =
    | { mode: 'redirect'; downloadUrl: string; sha256: string }
    | { mode: 'stream'; stream: Readable; originalName: string; mimeType: string; sizeBytes: number; sha256: string };

export function servedFileResponse(result: ServedFile): NextResponse {
    if (result.mode === 'redirect') {
        return NextResponse.redirect(result.downloadUrl, {
            status: 302,
            headers: { 'Cache-Control': 'private, no-cache, no-store', 'X-Content-SHA256': result.sha256 },
        });
    }
    // `toWeb` reads the file only as fast as the client takes it, and destroys
    // the stream when the client goes away.
    return new NextResponse(Readable.toWeb(result.stream) as ReadableStream<Uint8Array>, {
        status: 200,
        headers: {
            'Content-Type': result.mimeType || 'application/octet-stream',
            'Content-Disposition': contentDispositionHeaderWithLetters(result.originalName),
            'Content-Length': String(result.sizeBytes),
            'X-Content-SHA256': result.sha256,
            'Cache-Control': 'private, no-cache',
        },
    });
}
