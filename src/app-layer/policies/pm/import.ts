/**
 * Gates for imports (Islestone modules A39a and A39d; Islestone's
 * `import.policies.ts`, sub-phases 5.5a and 5.5b, same licensor; its owner decision
 * 724): an import is the act of one who administers the module
 * (`pm_admin.manage`), a person's only (no API key, agent or automation), who
 * also needs each key the import's writes ask, re-asked of the person when each
 * chunk runs. A page reads `mayImport` on the server; a component never
 * restates it.
 */
import type { RequestContext } from '@/app-layer/types';
import { isPersonContext } from '@/app-layer/request-context-kind';
import { assertPm, holdsPmKey, pmKeyReason, refusePm, type PmKey } from '@/app-layer/usecases/pm/policy';

export const mayImport = (ctx: RequestContext) => holdsPmKey(ctx, 'pm_admin', 'manage') && isPersonContext(ctx);

/** `pm_admin.manage`, then a person: anyone else is refused, and the refusal audited. */
export async function assertCanImport(ctx: RequestContext, importId = '-'): Promise<void> {
    await assertPm(ctx, ['pm_admin', 'manage'], 'WorkImport', importId);
    if (!isPersonContext(ctx)) {
        await refusePm(ctx, 'WorkImport', importId, 'NOT_A_PERSON', 'Imports are made by the signed-in person, not by an API key, an agent or an automation.');
    }
}

/** The keys an import's writes ask of the acting person, besides `pm_admin.manage`. */
const WRITE_KEYS: readonly PmKey[] = [
    ['pm_admin', 'manage'],
    ['pm_work_items', 'create'],
    ['pm_work_items', 'edit'],
    ['pm_work_items', 'assign'],
    ['pm_work_items', 'comment'],
];

/** What a tracker's import asks besides: it makes cycles of its sprints and milestones of its versions (A39d; decisions 726 and 727). */
const TRACKER_KEYS: readonly PmKey[] = [
    ['pm_cycles', 'manage'],
    ['pm_projects', 'edit'],
];

/** The first key the person lacks for an import's writes (its refusal reason), or null. */
export function missingImportKey(ctx: Pick<RequestContext, 'appPermissions'>, opts: { createsProject: boolean; tracker?: boolean }): string | null {
    const creates: readonly PmKey[] = opts.createsProject ? [['pm_projects', 'create']] : [];
    const keys = [...WRITE_KEYS, ...creates, ...(opts.tracker ? TRACKER_KEYS : [])];
    const missing = keys.find((key) => !holdsPmKey(ctx, ...key));
    return missing ? pmKeyReason(...missing) : null;
}

/** Undo deletes work items: asked of the person when they press it, and again of whoever its job acts as. */
export const mayDeleteImported = (ctx: Pick<RequestContext, 'appPermissions'>) => holdsPmKey(ctx, 'pm_admin', 'manage') && holdsPmKey(ctx, 'pm_work_items', 'delete');
export const mayUndoImport = (ctx: RequestContext) => mayImport(ctx) && mayDeleteImported(ctx);
export const assertCanDeleteImported = (ctx: RequestContext, importId: string) => assertPm(ctx, ['pm_work_items', 'delete'], 'WorkImport', importId);
