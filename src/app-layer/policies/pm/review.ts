/**
 * Who may do what with a work item's review steps (Islestone module A13a;
 * Islestone's `review.policies.ts`, its ADR 0009 and owner decisions 150, 158
 * and 160, same licensor). The usecases assert these predicates and the
 * detail renders `reviewAffordances`, asked on the server: a component never
 * restates a rule.
 *
 *   - **Edit steps not yet opened, send a round, withdraw it, add a
 *     reviewer:** `pm_work_items.edit`.
 *   - **Skip a step, close one whose reviewers left, remove a pending
 *     reviewer from an open step:** the item's assignee, whoever sent the
 *     round, or an admin of the module (`pm_admin.manage`), audited.
 *   - **Respond:** the person named as a reviewer of the open step, acting as
 *     themselves (`isPersonContext`), with `pm_work_items.view`, and never the
 *     item's assignee: a person does not review their own work.
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';

import { mayManageWorkConfig } from './work-config';
import { mayEditWorkItems, mayReadWorkItems } from './work-item';

/** Why a person may skip a step or close one whose reviewers left. */
export type ReviewStandingBasis = 'assignee' | 'sender' | 'admin';

/** The assignee, whoever sent the round, or an admin; `null` otherwise. */
export function reviewStandingBasis(
    ctx: RequestContext,
    item: { assigneeId: string | null },
    round: { startedByUserId: string | null } | null,
): ReviewStandingBasis | null {
    if (!mayEditWorkItems(ctx)) return null;
    if (item.assigneeId && item.assigneeId === ctx.userId) return 'assignee';
    if (round?.startedByUserId && round.startedByUserId === ctx.userId) return 'sender';
    if (mayManageWorkConfig(ctx)) return 'admin';
    return null;
}

/** Is this person the item's assignee, who may not review it? */
export function isOwnWork(userId: string, item: { assigneeId: string | null }): boolean {
    return Boolean(item.assigneeId) && item.assigneeId === userId;
}

/** May this caller respond to a step they are named on? */
export function mayRespondToReview(ctx: RequestContext, item: { assigneeId: string | null }, named: boolean): boolean {
    return named && isPersonContext(ctx) && mayReadWorkItems(ctx) && !isOwnWork(ctx.userId, item);
}

/** What the item's review section offers the viewer: the buttons, from the rules the usecases assert. */
export interface ReviewAffordances {
    /**
     * Edit the planned round's steps, or an open round's steps not yet opened;
     * with no live round (none yet, or the last one ended), plan a new one.
     */
    editSteps: boolean;
    /** "Send for review". */
    send: boolean;
    /** End the open round unfinished. */
    withdraw: boolean;
    /** Skip a step, close one whose reviewers left, remove a pending reviewer from an open step. */
    skip: boolean;
    /** The open step the viewer may respond to (or change their response on), or null. */
    respondStepId: string | null;
}

export function reviewAffordances(
    ctx: RequestContext,
    item: { assigneeId: string | null; closed: boolean; projectArchived: boolean },
    round: {
        status: string;
        startedByUserId: string | null;
        stepCount: number;
        openStep: { id: string; namesViewer: boolean } | null;
    } | null,
): ReviewAffordances {
    const writable = !item.projectArchived;
    const edit = writable && mayEditWorkItems(ctx);
    return {
        // `PUT …/review/steps` plans a new round when none is live: after
        // a completed round, or one withdrawn when the item closed, a person
        // may ask for review again.
        editSteps: edit,
        send: edit && !item.closed && round?.status === 'PLANNED' && round.stepCount > 0,
        withdraw: edit && round?.status === 'OPEN',
        skip: writable && round?.status === 'OPEN' && reviewStandingBasis(ctx, item, round) !== null,
        respondStepId:
            writable && round?.status === 'OPEN' && round.openStep && mayRespondToReview(ctx, item, round.openStep.namesViewer)
                ? round.openStep.id
                : null,
    };
}
