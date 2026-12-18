/**
 * Whether the caller may reach the PM module right now (module map, F1). The
 * module's `access` route answers it, behind the same gate as every other
 * route of the module; the module frame asks it before showing a page the
 * browser restored from a cache, so a withdrawn module's content never
 * reappears. Answers only the module's id, nothing of its data.
 *
 * It asks `pm.view` beside the gate: a member whose role in the module holds
 * no key (an AI_ADMIN, decision 817) reaches nothing of it.
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm } from './policy';

export async function confirmPmAccess(ctx: RequestContext): Promise<{ module: 'PM' }> {
    await assertPm(ctx, ['pm', 'view'], 'PmModule');
    return { module: 'PM' };
}
