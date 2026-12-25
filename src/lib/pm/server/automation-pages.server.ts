/**
 * What the PM Automations pages read on the server (Islestone module A35e;
 * Islestone's `automation-pages.server.ts`, sub-phase 5.1b, same licensor): the
 * request context, whether the viewer reads rules at all (a 404 otherwise, as
 * every refused page), what the pages offer them, and the work-item view
 * configuration the builder's choosers and a rule's names come from. Nothing
 * here is decided in a component.
 */
import { getTenantCtx } from '@/app-layer/context';
import { automationPageAffordances, mayReadAutomations } from '@/app-layer/policies/pm/automation';
import type { RequestContext } from '@/app-layer/types';
import { holdsPmKey } from '@/app-layer/usecases/pm/policy';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import { notFound } from '@/lib/errors/types';
import type { AutomationPageAffordances } from '@/lib/pm/automation/types';
import type { WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

import { orNotFound } from './work-item-pages.server';

export interface AutomationPageContext {
    affordances: AutomationPageAffordances;
    /** `null` for a viewer who may not read work items: the rules are listed, their names unread, and none is built. */
    work: { config: WorkItemViewConfig; affordances: WorkItemAffordances } | null;
}

function affordancesOf(ctx: RequestContext): AutomationPageAffordances {
    if (!mayReadAutomations(ctx)) throw notFound('Page not found');
    return automationPageAffordances(ctx);
}

/** What the Execution log and the analytics ask: whether the viewer reads rules, and what they are offered. */
export function automationSubpageContext(tenantSlug: string): Promise<AutomationPageAffordances> {
    return orNotFound(async () => affordancesOf(await getTenantCtx({ tenantSlug })));
}

export function automationPageContext(tenantSlug: string): Promise<AutomationPageContext> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const affordances = affordancesOf(ctx);
        const work = holdsPmKey(ctx, 'pm_work_items', 'view') ? { config: await getPmWorkItemViewConfig(ctx, {}), affordances: workItemAffordances(ctx) } : null;
        return { affordances, work };
    });
}
