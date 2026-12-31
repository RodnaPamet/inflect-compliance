import { NextRequest } from 'next/server';
import { z } from 'zod';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readModuleAgentUsage } from '@/app-layer/usecases/module-agent-usage';
import { liftModuleSkillPause } from '@/app-layer/usecases/module-skill-brake';

/**
 * How agents use each module the workspace holds (Inflect Business P12.3c;
 * U25), for the AI features page: per module, its agent tools, the agents
 * granted one, the tool calls and the proposals of the last 30 days, and what
 * people did with the proposals of each skill. Counts only. A Platform route,
 * so it answers for every module on one engine.
 *
 *   GET  …/admin/module-agent-usage
 *   POST …/admin/module-agent-usage   { module, skill }
 *
 * `admin.view`: every administrator reads it, as they read the engine gate.
 * `admin.manage` for the POST, which lets a skill that was paused here propose
 * again; the usecase also refuses whoever is no person.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('admin.view', async (_req: NextRequest, _args, ctx) =>
        jsonResponse(await readModuleAgentUsage(ctx)),
    ),
);

const LiftSchema = z.object({ module: z.enum(['CRM', 'ERP', 'PM']), skill: z.string().min(1).max(80) }).strict();

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('admin.manage', async (req: NextRequest, _args, ctx) => {
        await liftModuleSkillPause(ctx, LiftSchema.parse(await req.json()));
        return jsonResponse({ ok: true });
    }),
);
