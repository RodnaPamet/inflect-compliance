import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { proposeRunCodeEvidence } from '@/app-layer/usecases/agent-run-code';
import {
    PROPOSED_EVIDENCE_DESCRIPTION_MAX,
    PROPOSED_EVIDENCE_MAX_CONTROLS,
    PROPOSED_EVIDENCE_TITLE_MAX,
} from '@/lib/agentic/code-execution/proposed-evidence';

/**
 * "Attach as evidence" on a run's page (agent code execution, Step 5): queue
 * an EVIDENCE proposal for one of the run's code files. It writes NO Evidence;
 * a person approves it on the proposals page, and approval uploads the file as
 * the approver. The run page's own gate here (the proposer must see the file);
 * the usecase refuses a key, an agent and a job, and refuses everything while
 * the kind's brake is on.
 */
const BodySchema = z
    .object({
        title: z.string().max(PROPOSED_EVIDENCE_TITLE_MAX).nullable().optional(),
        description: z.string().max(PROPOSED_EVIDENCE_DESCRIPTION_MAX).nullable().optional(),
        controlIds: z.array(z.string().min(1).max(64)).max(PROPOSED_EVIDENCE_MAX_CONTROLS).optional(),
    })
    .strict();

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; id: string; artefactId: string }>(
        { keys: ['admin.view', 'admin.agent_registry_view'], mode: 'any' },
        async (req: NextRequest, routeArgs, ctx) => {
            const params = await routeArgs.params;
            const body = await parseJsonBody(req, BodySchema);
            return jsonResponse(await proposeRunCodeEvidence(ctx, params.id, params.artefactId, body), { status: 201 });
        },
    ),
);
