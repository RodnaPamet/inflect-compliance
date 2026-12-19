/**
 * What the PM intake pages read on the server (Islestone module A8;
 * Islestone's `intake-pages.server.ts`, same licensor): the request context
 * (`getTenantCtx`: membership, the workspace MFA gate and the module gate the
 * API asks), the forms the person may send a request through, and for the
 * Intake pages the view configuration the accept dialog's pickers read and
 * the writes they offer (`intakeAffordances`). A reader without the page's
 * key, or a form or project they cannot see, is a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { intakeAffordances, mayReadIntake } from '@/app-layer/policies/pm/intake';
import { getOpenIntakeForm, listOpenIntakeForms } from '@/app-layer/usecases/pm/intake-form';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import type { IntakeAffordances, OpenIntakeForm } from '@/lib/pm/intake/types';
import type { WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

import { orNotFound } from './work-item-pages.server';

export async function formsPageContext(tenantSlug: string): Promise<{ forms: OpenIntakeForm[] }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        return { forms: await listOpenIntakeForms(ctx) };
    });
}

export async function formPageContext(tenantSlug: string, formId: string): Promise<{ form: OpenIntakeForm }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        return { form: await getOpenIntakeForm(ctx, formId) };
    });
}

export async function intakePageContext(
    tenantSlug: string,
    opts: { projectKeyPrefix?: string } = {},
): Promise<{
    config: WorkItemViewConfig;
    workItemAffordances: WorkItemAffordances;
    affordances: IntakeAffordances;
    project: WorkItemViewConfig['projects'][number] | null;
}> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        if (!mayReadIntake(ctx)) (await import('next/navigation')).notFound();
        const config = await getPmWorkItemViewConfig(ctx);
        const project = opts.projectKeyPrefix ? (config.projects.find((p) => p.keyPrefix === opts.projectKeyPrefix) ?? null) : null;
        if (opts.projectKeyPrefix && !project) (await import('next/navigation')).notFound();
        return { config, workItemAffordances: workItemAffordances(ctx), affordances: intakeAffordances(ctx), project };
    });
}
