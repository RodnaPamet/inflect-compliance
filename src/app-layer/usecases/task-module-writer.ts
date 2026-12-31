/**
 * Naming a module as a transaction's task writer (Inflect Business P05.1b).
 *
 * Its own file so the reminder engine (`task-reminders.ts`) and the module
 * task writer (`task-module.ts`), which call each other, both import it
 * without importing each other.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { forbidden, notFound } from '@/lib/errors/types';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { taskAudiencesOf, taskAudiencesSetting, type TaskAudience } from '@/lib/modules/task-audiences';

/**
 * Name the module as this transaction's task writer, after checking the
 * workspace holds it and the caller is a person. A job acting on a module
 * task (P05.3) acts as the person it names, never as the workspace.
 */
export async function bindModuleTaskWriter(db: PrismaTx, ctx: RequestContext, moduleId: GrantedModuleId): Promise<void> {
    if (!(ctx.heldModules ?? []).includes(moduleId)) {
        throw notFound('Not found.', { reason: 'MODULE_NOT_GRANTED' });
    }
    if (!ctx.userId) {
        throw forbidden('A module task is changed by a person.', { reason: 'MODULE_TASK_NEEDS_PERSON' });
    }
    await db.$executeRawUnsafe(`SELECT set_config('app.task_writer_module', $1, true)`, moduleId);
}

/**
 * Run a module's own task work on one audience's tasks, whoever is acting
 * (Inflect Business P22). A step follows its record: when an approver who does
 * not manage employment accepts a register record, or somebody without the
 * payroll key restricts an employment, its tasks must still be settled or
 * moved. The audience is bound for `work` alone and put back after it, so
 * nothing `work` does not return is readable to the caller.
 */
export async function withModuleTaskAudienceInTx<T>(
    db: PrismaTx,
    ctx: RequestContext,
    audiences: readonly TaskAudience[],
    work: () => Promise<T>,
): Promise<T> {
    const own = taskAudiencesOf(ctx);
    const bind = (to: readonly TaskAudience[]) =>
        db.$executeRawUnsafe(`SELECT set_config('app.task_audiences', $1, true)`, taskAudiencesSetting(to));
    await bind([...own, ...audiences]);
    const done = await work();
    await bind(own);
    return done;
}
