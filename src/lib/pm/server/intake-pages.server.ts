/**
 * What the PM intake pages read on the server (Islestone module A8;
 * Islestone's `intake-pages.server.ts`, same licensor): the request context
 * (`getTenantCtx`: membership, the workspace MFA gate and the module gate the
 * API asks), the forms the person may send a request through, and for the
 * Intake pages the view configuration the accept dialog's pickers read, the
 * writes they offer (`intakeAffordances`) and whether they offer an AI model's
 * suggestion (7.2b). A reader without the page's key, or a form or project they
 * cannot see, is a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { intakeAffordances, mayReadIntake } from '@/app-layer/policies/pm/intake';
import { getOpenIntakeForm, listOpenIntakeForms } from '@/app-layer/usecases/pm/intake-form';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import type { RequestContext } from '@/app-layer/types';
import { env } from '@/env';
import type { IntakeAffordances, OpenIntakeForm } from '@/lib/pm/intake/types';
import type { QuestionOffer } from '@/lib/pm/question-offer';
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

/**
 * Whether the page offers an AI model's suggestion for the "Accept" dialog
 * (7.2b): never to whoever may not accept. The door to the model brings the agent
 * stack with it, so a deployment that has it closed neither loads nor asks it.
 */
async function suggestionOffer(ctx: RequestContext, { triage, createItems }: IntakeAffordances): Promise<QuestionOffer> {
    if (!triage || !createItems || env.AI_MODULE_QUESTIONS !== '1') return null;
    const [{ questionOffer }, { REQUEST_TRIAGE }] = await Promise.all([import('@/app-layer/usecases/pm/question-offer'), import('@/lib/modules/pm/questions/request-triage')]);
    return questionOffer(ctx, REQUEST_TRIAGE);
}

export async function intakePageContext(
    tenantSlug: string,
    opts: { projectKeyPrefix?: string } = {},
): Promise<{
    config: WorkItemViewConfig;
    workItemAffordances: WorkItemAffordances;
    affordances: IntakeAffordances;
    suggestion: QuestionOffer;
    project: WorkItemViewConfig['projects'][number] | null;
}> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        if (!mayReadIntake(ctx)) (await import('next/navigation')).notFound();
        const config = await getPmWorkItemViewConfig(ctx);
        const project = opts.projectKeyPrefix ? (config.projects.find((p) => p.keyPrefix === opts.projectKeyPrefix) ?? null) : null;
        if (opts.projectKeyPrefix && !project) (await import('next/navigation')).notFound();
        const affordances = intakeAffordances(ctx);
        return { config, workItemAffordances: workItemAffordances(ctx), affordances, suggestion: await suggestionOffer(ctx, affordances), project };
    });
}
