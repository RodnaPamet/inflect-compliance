import { askAssistant, AskAssistantSchema } from '@/app-layer/usecases/assistant';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';

/**
 * PR-10 — conversational assistant. Read-mostly: answers questions from live
 * tenant data and queues actions as agent-proposals for human approval (never a
 * direct mutation). The keys are the least anybody who has it holds: of the
 * compliance product (`controls.view`), or of a module that declares itself to
 * the assistant (`pm.view`, Islestone module 6.4d). Who has it, and for what,
 * is decided in the turn by one function (`requireAssistantAccess`).
 */
export const POST = withApiErrorHandling(requirePermission<{ tenantSlug: string }>({ keys: ['controls.view', 'crm.view', 'erp.bank_view', 'pm.view'], mode: 'any' }, async (req, _a, ctx) => {
    const body = await parseJsonBody(req, AskAssistantSchema);
    return jsonResponse(await askAssistant(ctx, body));
}));
