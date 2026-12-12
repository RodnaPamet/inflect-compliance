/**
 * The HTTP response for a file a usecase has already gated and opened: a 302
 * to a presigned URL (S3), or the bytes streamed through the server (local).
 * The same headers as the evidence download route; used by the evidence
 * request item downloads (Infleqt Audit 3b, #6237).
 */
import { NextResponse } from 'next/server';
import type { Readable } from 'node:stream';
import { contentDispositionHeader, sanitizeContentDispositionFilename } from './content-disposition';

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
    const nodeStream = result.stream;
    const webStream = new ReadableStream({
        start(controller) {
            nodeStream.on('data', (chunk: string | Buffer) =>
                controller.enqueue(new Uint8Array(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))),
            );
            nodeStream.on('end', () => controller.close());
            nodeStream.on('error', (err: Error) => controller.error(err));
        },
        cancel() {
            nodeStream.destroy();
        },
    });
    return new NextResponse(webStream, {
        status: 200,
        headers: {
            'Content-Type': result.mimeType || 'application/octet-stream',
            'Content-Disposition': contentDispositionHeader(sanitizeContentDispositionFilename(result.originalName)),
            'Content-Length': String(result.sizeBytes),
            'X-Content-SHA256': result.sha256,
            'Cache-Control': 'private, no-cache',
        },
    });
}
