/**
 * Gates for the PM module's repeats (Islestone module A7d; Islestone's
 * `recurrence.policies.ts`, same licensor; its owner decision 72).
 *
 * Setting, changing, holding or resuming a repeat takes `pm_work_items.create`
 * (the job makes items as the person) and `pm_work_items.edit` (it changes
 * the item); stopping one takes `pm_work_items.edit` alone. The job asks
 * `mayCreateWorkItem` of the rule's owner, re-resolved, before each copy.
 */
import type { RequestContext } from '@/app-layer/types';

import { assertCanCreateWorkItem, assertCanEditWorkItems, mayCreateWorkItem, mayEditWorkItems } from './work-item';

type Viewer = Pick<RequestContext, 'appPermissions'>;

/** Whether the viewer may set a repeat (the detail's Repeat control). */
export const maySetRepeats = (ctx: Viewer) => mayCreateWorkItem(ctx) && mayEditWorkItems(ctx);

export async function assertCanSetRepeats(ctx: RequestContext, id = '-'): Promise<void> {
    await assertCanCreateWorkItem(ctx);
    await assertCanEditWorkItems(ctx, id);
}
