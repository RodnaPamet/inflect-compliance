/**
 * Dashboards' pure rules in the PM module (Islestone module A23b; Islestone's
 * `tests/unit/analytics/dashboards.test.ts`, same licensor; its owner decisions
 * 326 to 328): the widget schema (the grid's bounds, the union on the type, the
 * scope as the saved-view filters less custom fields); the default composition
 * fitting its own schema and grid; and the scope and window helpers. Who keeps,
 * changes and deletes a dashboard is held in `pm-policies.test.ts`.
 */
import { CreateDashboardSchema, SetDashboardWidgetsSchema, UpdateDashboardSchema } from '@/app-layer/schemas/pm/dashboard.schemas';
import { DASHBOARD_WIDGET_TYPES, resolveWidgetWindow, scopeAsListFilters, scopeFromView } from '@/lib/pm/analytics/dashboard';
import { DashboardWidgetInputSchema, parseStoredWidget } from '@/lib/pm/analytics/dashboard-widget-schema';
import { DEFAULT_DASHBOARD, defaultWidgetShape, defaultWidgetSize } from '@/lib/pm/analytics/default-dashboard';

describe('the widget schema', () => {
    const fits = (input: unknown) => DashboardWidgetInputSchema.safeParse(input).success;
    const counts = { type: 'COUNTS', config: { scope: { filters: {} }, window: { kind: 'weeks', weeks: 12 } }, position: { x: 0, y: 0 }, size: { w: 12, h: 3 } };

    it("takes each type with its own configuration and refuses another type's", () => {
        const refused = DASHBOARD_WIDGET_TYPES.filter((type) => !fits({ ...defaultWidgetShape(type), position: { x: 0, y: 0 }, size: defaultWidgetSize(type) }));
        expect(refused).toEqual([]);
        expect(fits({ ...counts, config: { ...counts.config, bin: 'week' } })).toBe(false);
        expect(fits({ ...counts, type: 'BURN_UP' })).toBe(false);
        expect(fits({ ...counts, type: 'VELOCITY' })).toBe(false);
    });

    it.each([
        ['x past the grid', { position: { x: 48, y: 0 } }, false],
        ['wider than the grid', { size: { w: 13, h: 3 } }, false],
        ['taller than the bound', { size: { w: 1, h: 25 } }, false],
        ['a window of ten weeks', { config: { ...counts.config, window: { kind: 'weeks', weeks: 10 } } }, false],
        ["a team's current cycle", { config: { ...counts.config, window: { kind: 'cycle', teamId: 't1' } } }, true],
        ['a label and a search', { config: { ...counts.config, scope: { filters: { labelId: ['a'] }, q: 'x' } } }, true],
        ['a custom field', { config: { ...counts.config, scope: { filters: { 'cf.f1': ['a'] } } } }, false],
        ['an unknown filter', { config: { ...counts.config, scope: { filters: { ownerId: ['a'] } } } }, false],
        ['a title too long', { title: 'x'.repeat(121) }, false],
    ])('%s: taken is %s', (_what, change, taken) => {
        expect(fits({ ...counts, ...change })).toBe(taken);
    });

    it('reads a stored configuration that no longer parses as null', () => {
        expect(parseStoredWidget('COUNTS', counts.config)).toEqual({ type: 'COUNTS', config: counts.config });
        expect(parseStoredWidget('BURN_UP', { measure: 'velocity' })).toBeNull();
    });

    it('takes a name of 1 to 80 characters, and refuses a change that changes nothing', () => {
        expect(CreateDashboardSchema.safeParse({ name: 'x'.repeat(81) }).success).toBe(false);
        expect(CreateDashboardSchema.parse({ name: 'Mine' }).visibility).toBe('PERSONAL');
        expect(UpdateDashboardSchema.safeParse({}).success).toBe(false);
        expect(SetDashboardWidgetsSchema.safeParse({ widgets: [counts] }).success).toBe(true);
    });
});

describe("the default composition (Islestone's decision 326)", () => {
    it("is the Analytics page's charts, each fitting its schema and the grid, none overlapping", () => {
        expect(DEFAULT_DASHBOARD.widgets.map((w) => w.type)).toEqual(['COUNTS', 'THROUGHPUT', 'CYCLE_TIME', 'LEAD_TIME', 'CUMULATIVE_FLOW', 'BURN_UP', 'TIME_WAITING']);
        const misfits = DEFAULT_DASHBOARD.widgets.filter((w) => !DashboardWidgetInputSchema.safeParse({ ...w.shape, title: w.title, position: w.position, size: w.size }).success || w.position.x + w.size.w > 12);
        expect(misfits).toEqual([]);
        const cells = DEFAULT_DASHBOARD.widgets.flatMap((w) => Array.from({ length: w.size.w * w.size.h }, (_, i) => `${w.position.x + (i % w.size.w)}:${w.position.y + Math.floor(i / w.size.w)}`));
        expect(new Set(cells).size).toBe(cells.length);
    });
});

describe('scopes and windows', () => {
    it("a scope is the list's filters, comma-joined, the search kept", () => {
        expect(scopeAsListFilters({ filters: { labelId: ['a', 'b'], projectId: [] }, q: ' bug ' })).toEqual({ labelId: 'a,b', q: 'bug' });
    });

    it('starting from a view copies its built-in filters once and names what it leaves out', () => {
        expect(scopeFromView({ filters: { labelId: ['a'], 'cf.f1': ['x'], stateCategory: ['DONE'] }, q: 'q' })).toEqual({ scope: { filters: { labelId: ['a'] }, q: 'q' }, leftOut: ['cf.f1', 'stateCategory'] });
    });

    it("a window of weeks ends today; a cycle window is the team's current cycle up to today, or nothing", () => {
        expect(resolveWidgetWindow({ kind: 'weeks', weeks: 4 }, '2026-11-27', [])).toEqual({ from: '2026-10-31', to: '2026-11-27' });
        const cycles = [
            { id: 'old', teamId: 't1', startsOn: '2026-11-02', endsOn: '2026-11-15', status: 'COMPLETED' },
            { id: 'now', teamId: 't1', startsOn: '2026-11-16', endsOn: '2026-11-29', status: 'CURRENT' },
        ];
        expect(resolveWidgetWindow({ kind: 'cycle', teamId: 't1' }, '2026-11-27', cycles)).toEqual({ from: '2026-11-16', to: '2026-11-27', cycleId: 'now' });
        expect(resolveWidgetWindow({ kind: 'cycle', teamId: 't2' }, '2026-11-27', cycles)).toBeNull();
    });
});
