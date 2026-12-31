/**
 * The PM module's saved views (Islestone module A5a): the configuration's
 * shape and who may save, change and delete a view, by the person's role in
 * the module.
 *
 *   - The configuration names exactly the filters, orders and lanes the
 *     module's views have: its lists are held equal to the views' own.
 *   - The policy is Islestone's decisions 59 and 60 on the `pm_views` keys:
 *     a VIEWER saves only personal views, only the creator changes a view,
 *     and a module Admin deletes another person's shared view (moderation),
 *     never their personal one.
 */
import { LANE_BY_VALUES } from '@/components/pm/work-items/board/board-model';
import { WORK_ITEM_FILTER_KEYS } from '@/components/pm/work-items/filter-defs';
import { mayChangeSavedView, mayReadSavedViews, maySaveSavedView, savedViewAffordances, savedViewDeleteBasis } from '@/app-layer/policies/pm/saved-view';
import { pmPermissionsForRole, type PmModuleRole } from '@/lib/modules/pm/contract/roles';
import { PmSavedViewConfigSchema, VIEW_FILTER_KEYS, VIEW_LANES } from '@/lib/pm/work-items/saved-view';
import { CreateSavedViewSchema } from '@/app-layer/schemas/pm/saved-view.schemas';

const viewer = (role: PmModuleRole | null, userId = 'me') => ({ userId, appPermissions: pmPermissionsForRole(role) as never });

describe('the saved-view configuration', () => {
    it('names the same filters and lanes the views have', () => {
        expect([...VIEW_FILTER_KEYS]).toEqual([...WORK_ITEM_FILTER_KEYS]);
        expect([...VIEW_LANES]).toEqual([...LANE_BY_VALUES]);
    });

    it('takes the defaults, a field filter and the known orders and lanes', () => {
        expect(PmSavedViewConfigSchema.parse({})).toEqual({ filters: {}, sort: 'manual', laneBy: 'none' });
        const parsed = PmSavedViewConfigSchema.parse({ filters: { priority: ['HIGH'], 'cf.abc123': ['set'] }, sort: 'updated', laneBy: 'assignee' });
        expect(parsed.filters).toEqual({ priority: ['HIGH'], 'cf.abc123': ['set'] });
        expect(PmSavedViewConfigSchema.parse({ laneBy: 'cf:abc123' }).laneBy).toBe('cf:abc123');
        // A10a: the waiting-on filter and lanes are saved like the assignee's.
        // A13d: and the reviewer filter; its people are never a lane.
        expect(PmSavedViewConfigSchema.parse({ filters: { reviewerId: ['u1', 'me'] } }).filters).toEqual({ reviewerId: ['u1', 'me'] });
        const waiting = PmSavedViewConfigSchema.parse({ filters: { waitingOnId: ['u1', 'none'] }, laneBy: 'waitingOn' });
        expect(waiting).toMatchObject({ filters: { waitingOnId: ['u1', 'none'] }, laneBy: 'waitingOn' });
        // 6.3b: the agents' filter is saved too; My Work's own section and its order are not a view's.
        expect(PmSavedViewConfigSchema.parse({ filters: { delegate: ['ag-1', 'any', 'none'] } }).filters).toEqual({ delegate: ['ag-1', 'any', 'none'] });
        expect(PmSavedViewConfigSchema.safeParse({ filters: { agentAsks: ['me'] } }).success).toBe(false);
        expect(PmSavedViewConfigSchema.safeParse({ sort: 'asked' }).success).toBe(false);
    });

    it('refuses an unknown filter, order, lane or member', () => {
        expect(PmSavedViewConfigSchema.safeParse({ filters: { reviewStepId: ['x'] } }).success).toBe(false);
        expect(PmSavedViewConfigSchema.safeParse({ filters: { 'cf.a b': ['x'] } }).success).toBe(false);
        expect(PmSavedViewConfigSchema.safeParse({ sort: 'title' }).success).toBe(false);
        expect(PmSavedViewConfigSchema.safeParse({ laneBy: 'goal' }).success).toBe(false);
        expect(PmSavedViewConfigSchema.safeParse({ laneBy: 'cf:a b' }).success).toBe(false);
    });

    it("takes the timeline's settings whole or not at all (A15)", () => {
        const timeline = { zoom: 'month', showCriticalPath: false, showNoDates: true };
        expect(PmSavedViewConfigSchema.parse({ timeline }).timeline).toEqual(timeline);
        expect(PmSavedViewConfigSchema.safeParse({ timeline: { zoom: 'week' } }).success).toBe(false);
        expect(PmSavedViewConfigSchema.safeParse({ timeline: { ...timeline, zoom: 'year' } }).success).toBe(false);
        expect(PmSavedViewConfigSchema.safeParse({ timeline: { ...timeline, markers: [] } }).success).toBe(false);
    });

    it("takes the calendar's settings whole or not at all (A17)", () => {
        const calendar = { showCycles: false, showMilestones: true };
        expect(PmSavedViewConfigSchema.parse({ calendar }).calendar).toEqual(calendar);
        expect(PmSavedViewConfigSchema.safeParse({ calendar: { showCycles: true } }).success).toBe(false);
        expect(PmSavedViewConfigSchema.safeParse({ calendar: { ...calendar, month: '2026-03' } }).success).toBe(false);
    });

    it('takes the list, board, timeline and calendar layouts, and no other', () => {
        const base = { name: 'Mine', config: {} };
        for (const layout of ['LIST', 'BOARD', 'TIMELINE', 'CALENDAR']) expect(CreateSavedViewSchema.safeParse({ ...base, layout }).success).toBe(true);
        expect(CreateSavedViewSchema.safeParse({ ...base, layout: 'CANVAS' }).success).toBe(false);
    });
});

describe('who may save, change and delete a view', () => {
    const own = (visibility: 'PERSONAL' | 'SHARED') => ({ createdByUserId: 'me', visibility });
    const theirs = (visibility: 'PERSONAL' | 'SHARED') => ({ createdByUserId: 'them', visibility });

    it('every module role but a guest reads views; nobody without a role does', () => {
        for (const role of ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] as const) expect(mayReadSavedViews(viewer(role))).toBe(true);
        expect(mayReadSavedViews(viewer('GUEST'))).toBe(false);
        expect(mayReadSavedViews(viewer(null))).toBe(false);
    });

    it('a VIEWER saves and changes its own personal views, never a shared one', () => {
        const v = viewer('VIEWER');
        expect(maySaveSavedView(v, 'PERSONAL')).toBe(true);
        expect(maySaveSavedView(v, 'SHARED')).toBe(false);
        expect(mayChangeSavedView(v, own('PERSONAL'))).toBe(true);
        expect(mayChangeSavedView(v, own('PERSONAL'), 'SHARED')).toBe(false);
        expect(mayChangeSavedView(v, own('SHARED'))).toBe(false);
        expect(savedViewDeleteBasis(v, own('PERSONAL'))).toBe('creator');
        expect(savedViewDeleteBasis(v, theirs('SHARED'))).toBeNull();
    });

    it('a MEMBER shares, but changes only its own views and moderates nothing', () => {
        const v = viewer('MEMBER');
        expect(maySaveSavedView(v, 'SHARED')).toBe(true);
        expect(mayChangeSavedView(v, own('SHARED'))).toBe(true);
        expect(mayChangeSavedView(v, theirs('SHARED'))).toBe(false);
        expect(savedViewDeleteBasis(v, theirs('SHARED'))).toBeNull();
        expect(savedViewAffordances(v)).toEqual({ savePersonal: true, saveShared: true, moderate: false });
    });

    it('a module Admin deletes another person\'s shared view as moderation, never their personal one, and changes neither', () => {
        for (const role of ['OWNER', 'ADMIN'] as const) {
            const v = viewer(role);
            expect(savedViewDeleteBasis(v, theirs('SHARED'))).toBe('moderation');
            expect(savedViewDeleteBasis(v, theirs('PERSONAL'))).toBeNull();
            expect(mayChangeSavedView(v, theirs('SHARED'))).toBe(false);
            expect(savedViewAffordances(v).moderate).toBe(true);
        }
    });
});
