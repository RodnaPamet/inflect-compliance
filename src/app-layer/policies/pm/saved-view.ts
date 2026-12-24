/**
 * Who may see, save, change and delete a PM saved view (Islestone module A5a;
 * Islestone's `saved-view.policies.ts`, same licensor; its owner decisions 59
 * and 60), on the module's keys (the module map, section 5): `pm_views.view`,
 * `.create`, `.edit` and `.share`, and `pm_admin.manage` for moderation.
 *
 *   - see: your own personal views, and every shared view whose scope you can
 *     see (`pm_views.view`; the scope is the repository's predicate);
 *   - save a personal view: `pm_views.create`; a shared one, or share it
 *     later: also `pm_views.share`. The module's VIEWER holds `create` and
 *     `edit` but not `share`, so it saves, changes and deletes its own
 *     personal views and never a shared one;
 *   - change or delete: the CREATOR only, holding `pm_views.edit` (and
 *     `pm_views.share` for a shared view);
 *   - a module Admin (`pm_admin.manage`) may DELETE someone else's shared
 *     view, for moderation (audited `SAVED_VIEW_MODERATED`), never change it.
 *
 * The keys come from the person's role in the module (owner decision 802),
 * never an inflect role. Each rule is a predicate the pages ask on the server
 * and the usecases ask (which audit a refusal past the route's key as
 * `AUTHZ_DENIED`).
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey } from '@/app-layer/usecases/pm/policy';

export type SavedViewViewer = Pick<RequestContext, 'userId' | 'appPermissions'>;

type ViewsKey = 'view' | 'create' | 'edit' | 'share';

const holds = (ctx: SavedViewViewer, key: ViewsKey) => holdsPmKey(ctx, 'pm_views', key);
const isModuleAdmin = (ctx: SavedViewViewer) => holdsPmKey(ctx, 'pm_admin', 'manage');

export interface ViewOwnership {
    createdByUserId: string;
    visibility: 'PERSONAL' | 'SHARED';
}

export const mayReadSavedViews = (ctx: SavedViewViewer) => holds(ctx, 'view');

export function maySaveSavedView(ctx: SavedViewViewer, visibility: 'PERSONAL' | 'SHARED'): boolean {
    return holds(ctx, 'create') && (visibility === 'PERSONAL' || holds(ctx, 'share'));
}

/** Rename, re-filter, re-share or unshare: the creator, holding the keys the result needs. */
export function mayChangeSavedView(ctx: SavedViewViewer, view: ViewOwnership, nextVisibility?: 'PERSONAL' | 'SHARED'): boolean {
    if (view.createdByUserId !== ctx.userId || !holds(ctx, 'edit')) return false;
    const touchesShared = view.visibility === 'SHARED' || nextVisibility === 'SHARED';
    return !touchesShared || holds(ctx, 'share');
}

/** Why a delete is allowed: the creator's own, or a module Admin moderating; `null` when not. */
export function savedViewDeleteBasis(ctx: SavedViewViewer, view: ViewOwnership): 'creator' | 'moderation' | null {
    if (mayChangeSavedView(ctx, view)) return 'creator';
    if (view.visibility === 'SHARED' && view.createdByUserId !== ctx.userId && holds(ctx, 'edit') && isModuleAdmin(ctx)) {
        return 'moderation';
    }
    return null;
}

/** What the views menu offers this viewer, asked on the server. */
export function savedViewAffordances(ctx: SavedViewViewer) {
    return {
        savePersonal: maySaveSavedView(ctx, 'PERSONAL'),
        saveShared: maySaveSavedView(ctx, 'SHARED'),
        moderate: isModuleAdmin(ctx) && holds(ctx, 'edit'),
    };
}

/** The module gate and `pm_views.view`, a refusal audited. */
export const assertCanReadSavedViews = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_views', 'view'], 'SavedView', id);
