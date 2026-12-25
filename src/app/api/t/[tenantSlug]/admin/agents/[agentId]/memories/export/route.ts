/**
 * GET `/api/t/:slug/admin/agents/:agentId/memories/export` — one agent's
 * memories in use, as a CSV file in the exporter's language
 * (`docs/agent-memory-design.md`).
 *
 * `agent_memory.view`, and a person only. The usecase audits
 * `AGENT_MEMORIES_EXPORTED` with the count and refuses an agent with nothing in
 * use (409). Its own rule in `route-permissions.ts`, above the register's
 * catch-all.
 */
import { NextRequest, NextResponse } from 'next/server';

import { exportAgentMemories } from '@/app-layer/usecases/agent-memory';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; agentId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('agent_memory.view', async (req: NextRequest, { params }, ctx) => {
        const { agentId } = await params;
        const { filename, csv } = await exportAgentMemories(ctx, agentId, { locale: exporterLocale(req) });
        return new NextResponse(csv, {
            status: 200,
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(filename),
                'Cache-Control': 'no-store',
            },
        });
    }),
);
