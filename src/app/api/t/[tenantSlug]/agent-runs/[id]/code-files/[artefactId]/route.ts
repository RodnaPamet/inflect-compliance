import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { readRunCodeFile } from '@/app-layer/usecases/agent-run-code';

export const runtime = 'nodejs';

/**
 * One file a run's `run_code` call left in `/work/out` (agent code execution,
 * Step 5), decrypted, under the run page's own gate.
 *
 * A program wrote it and a model wrote the program, so it is served as data:
 * INLINE only as a PNG, JPEG, GIF or WebP whose bytes match its name
 * (`inlineImageType`), so the run page can show a chart; everything else,
 * SVG included, as an `application/octet-stream` attachment a browser never
 * renders. Every answer carries `nosniff` and a CSP that allows nothing and
 * sandboxes the document, so even a mislabelled file cannot run script on
 * Inflect's origin.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; id: string; artefactId: string }>(
        { keys: ['admin.view', 'admin.agent_registry_view'], mode: 'any' },
        async (_req: NextRequest, routeArgs, ctx) => {
            const params = await routeArgs.params;
            const file = await readRunCodeFile(ctx, params.id, params.artefactId);
            const inline = file.inlineType !== null;
            return new NextResponse(new Uint8Array(file.content), {
                status: 200,
                headers: {
                    'Content-Type': inline ? (file.inlineType as string) : 'application/octet-stream',
                    'Content-Disposition': contentDispositionHeader(file.name, inline ? 'inline' : 'attachment'),
                    'Content-Length': String(file.content.length),
                    'Cache-Control': 'private, no-store',
                    'X-Content-Type-Options': 'nosniff',
                    'Content-Security-Policy': "default-src 'none'; sandbox",
                    'X-Code-File-Sha256': file.sha256,
                },
            });
        },
    ),
);
