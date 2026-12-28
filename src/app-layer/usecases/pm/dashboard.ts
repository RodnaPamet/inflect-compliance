/**
 * The PM module's dashboards (Islestone module A23b; Islestone's
 * `usecases/dashboard.ts`, same licensor; its sub-phase 3.6d and owner
 * decisions 326 to 329).
 *
 *   - **Who** (`policies/pm/analytics.ts`): every holder of
 *     `pm_analytics.view` keeps personal dashboards, Viewers included; shared
 *     ones are made, kept shared and changed by holders of
 *     `pm_analytics.share`, and only by their creator; a module Admin may
 *     delete somebody else's shared dashboard (`DASHBOARD_MODERATED`) and
 *     never changes it. Another person's personal dashboard is a 404. A
 *     refusal decided here, past the route's key, is audited `AUTHZ_DENIED`.
 *   - **The default** is a composition in code (`DEFAULT_DASHBOARD`), never a
 *     row; the list describes it.
 *   - **Widgets** are parsed on every write and every read: a stored
 *     configuration that no longer parses reads as `shape: null` and never
 *     fails the dashboard. A layout write replaces the whole list in one
 *     transaction on the version the caller read (428 without it, 409
 *     `VERSION_CONFLICT` with the server's dashboard), at most 24 widgets (400
 *     `DASHBOARD_TOO_LARGE`); a person keeps at most 50 dashboards (409
 *     `DASHBOARD_LIMIT`).
 *   - **What a widget shows is read later, by the viewer**: nothing here reads
 *     a measure; each widget's analytics read runs under the viewer's own
 *     visibility and keys, so a shared dashboard can show
 *     different figures to different people. A widget that names a project its
 *     viewer does not see reads as naming one that is not there (8.4b,
 *     `domain/pm/unseen-projects.ts`).
 *   - **Audit**: counts and types, never a filter's values, which can hold a
 *     person's id. Names and titles are sanitised plaintext, like saved views'.
 *   - **A member's removal** deletes their personal dashboards in its
 *     transaction (`deletePersonalDashboardsOfRemovedMember`); a create takes a
 *     per-person advisory lock first (so the bound of 50 holds under concurrent
 *     creates), then locks the creator's membership, so it never outlives the
 *     removal.
 */
import type { Prisma } from '@prisma/client';

import { withUnseenBack, withoutUnseen } from '@/app-layer/domain/pm/unseen-projects';
import { logEvent } from '@/app-layer/events/audit';
import { assertCanViewAnalytics, dashboardAffordances, dashboardDeleteBasis, mayChangeDashboard, maySaveDashboard } from '@/app-layer/policies/pm/analytics';
import { unseenProjects, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { DASHBOARD_LIST_CAP, DashboardRepository, type DashboardRow, type DashboardSummaryRow, type DashboardWidgetRow, type DashboardWidgetWrite } from '@/app-layer/repositories/pm/DashboardRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, ConflictError, badRequest, notFound } from '@/lib/errors/types';
import {
    DASHBOARD_LIMIT,
    DASHBOARD_LIMITS,
    DASHBOARD_TOO_LARGE,
    type DashboardData,
    type DashboardListResponse,
    type DashboardSummary,
    type DashboardVisibilityName,
    type DashboardWidgetData,
    type WidgetShape,
} from '@/lib/pm/analytics/dashboard';
import { DashboardWidgetInputSchema, parseStoredWidget, type DashboardWidgetInput } from '@/lib/pm/analytics/dashboard-widget-schema';
import { DEFAULT_DASHBOARD } from '@/lib/pm/analytics/default-dashboard';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { refusePm } from './policy';

// ─── Shapes ─────────────────────────────────────────────────────────

function toWidgetData(row: DashboardWidgetRow, unseen: ReadonlySet<string>): DashboardWidgetData {
    const shape = parseStoredWidget(row.type, row.configJson);
    return {
        id: row.id,
        type: row.type,
        title: row.title,
        // A configuration that no longer parses reads as null: the widget says so, the rest shows.
        shape: withoutUnseen((shape as WidgetShape | null) ?? null, unseen),
        position: { x: row.x, y: row.y },
        size: { w: row.w, h: row.h },
    };
}

function toSummary(row: DashboardSummaryRow, ctx: RequestContext, members: ReadonlySet<string>): DashboardSummary {
    return {
        id: row.id,
        name: row.name,
        visibility: row.visibility,
        version: row.version,
        mine: row.createdByUserId === ctx.userId,
        createdByFormerMember: !members.has(row.createdByUserId),
        updatedAt: row.updatedAt.toISOString(),
    };
}

/** The private projects the caller does not see: what no widget may name to them. */
const unseenBy = async (db: PrismaTx, ctx: RequestContext) => unseenProjects(ctx, db, await visibleProjects(ctx, db));

function toDashboardData(row: DashboardRow, ctx: RequestContext, members: ReadonlySet<string>, unseen: ReadonlySet<string>): DashboardData {
    return {
        ...toSummary(row, ctx, members),
        widgets: row.widgets.map((w) => toWidgetData(w, unseen)),
        viewer: dashboardAffordances(ctx, row),
    };
}

/** Of `userIds`, those who still hold a membership of the workspace: anybody else is a former member. */
async function membersAmong(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<Set<string>> {
    return new Set((await PmMemberRepository.partiesOf(db, ctx, userIds)).keys());
}

async function readDashboard(db: PrismaTx, ctx: RequestContext, id: string): Promise<DashboardData> {
    const row = await DashboardRepository.getReadable(db, ctx, id);
    if (!row) throw notFound('Dashboard not found');
    const members = await membersAmong(db, ctx, [row.createdByUserId]);
    return toDashboardData(row, ctx, members, await unseenBy(db, ctx));
}

// ─── Input ──────────────────────────────────────────────────────────

function cleanName(raw: string): string {
    const name = sanitizePlainText(raw).replace(/[\r\n\t]+/g, ' ').trim();
    if (!name) throw badRequest('A dashboard needs a name.');
    return name.slice(0, DASHBOARD_LIMITS.nameLength);
}

function cleanTitle(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const title = sanitizePlainText(raw).replace(/[\r\n\t]+/g, ' ').trim();
    return title ? title.slice(0, DASHBOARD_LIMITS.titleLength) : null;
}

/** A widget as stored: parsed again (a caller may skip the route), its title and search text sanitised. */
function widgetWrite(input: DashboardWidgetInput, keepId: boolean): DashboardWidgetWrite {
    const result = DashboardWidgetInputSchema.safeParse(input);
    if (!result.success) throw badRequest(result.error.issues[0]?.message ?? 'A widget does not fit its type.', { reason: 'WIDGET_INVALID' });
    const parsed = result.data;
    const config = { ...parsed.config, scope: { ...parsed.config.scope } };
    const q = config.scope.q ? sanitizePlainText(config.scope.q).trim() : '';
    if (q) config.scope.q = q;
    else delete config.scope.q;
    return {
        ...(keepId && parsed.id ? { id: parsed.id } : {}),
        type: parsed.type,
        title: cleanTitle(parsed.title),
        configJson: config as Prisma.InputJsonValue,
        x: parsed.position.x,
        y: parsed.position.y,
        w: parsed.size.w,
        h: parsed.size.h,
    };
}

function assertWidgetCount(count: number): void {
    if (count > DASHBOARD_LIMITS.widgets) {
        throw new AppError(`A dashboard holds at most ${DASHBOARD_LIMITS.widgets} widgets.`, DASHBOARD_TOO_LARGE, 400, true, { reason: DASHBOARD_TOO_LARGE, count, limit: DASHBOARD_LIMITS.widgets });
    }
}

/** What the audit names about widgets: how many, and of which types; never a scope's values. */
function widgetCounts(widgets: readonly { type: string }[]): { widgetCount: number; types: Record<string, number> } {
    const types: Record<string, number> = {};
    for (const w of widgets) types[w.type] = (types[w.type] ?? 0) + 1;
    return { widgetCount: widgets.length, types };
}

async function throwConflict(db: PrismaTx, ctx: RequestContext, id: string): Promise<never> {
    const current = await DashboardRepository.getReadable(db, ctx, id);
    if (!current) throw notFound('Dashboard not found');
    const members = await membersAmong(db, ctx, [current.createdByUserId]);
    throw new ConflictError('The dashboard changed since you read it.', { reason: 'VERSION_CONFLICT', version: current.version, dashboard: toDashboardData(current, ctx, members, await unseenBy(db, ctx)) });
}

// ─── Reads ──────────────────────────────────────────────────────────

/** The caller's own dashboards and every shared one, by name, and the default described. */
export async function listDashboards(ctx: RequestContext): Promise<DashboardListResponse> {
    await assertCanViewAnalytics(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const rows = await DashboardRepository.list(db, ctx);
        const shown = rows.slice(0, DASHBOARD_LIST_CAP);
        const others = [...new Set(shown.filter((r) => r.createdByUserId !== ctx.userId).map((r) => r.createdByUserId))];
        const members = await membersAmong(db, ctx, others);
        members.add(ctx.userId);
        return { dashboards: shown.map((r) => toSummary(r, ctx, members)), truncated: rows.length > DASHBOARD_LIST_CAP, default: DEFAULT_DASHBOARD };
    });
}

/** One dashboard the caller may see, with its widgets and what the caller may do with it; another person's personal one is a 404. */
export async function getDashboard(ctx: RequestContext, id: string): Promise<DashboardData> {
    await assertCanViewAnalytics(ctx);
    return runInPmReadContext(ctx, (db) => readDashboard(db, ctx, id));
}

// ─── Writes ─────────────────────────────────────────────────────────

export interface CreateDashboardInput {
    name: string;
    visibility: DashboardVisibilityName;
    widgets?: DashboardWidgetInput[];
}

export async function createDashboard(ctx: RequestContext, input: CreateDashboardInput): Promise<DashboardData> {
    await assertCanViewAnalytics(ctx);
    if (!maySaveDashboard(ctx, input.visibility)) {
        await refusePm(ctx, 'Dashboard', 'new', 'DASHBOARD_SHARE_NOT_PERMITTED', 'You do not have permission to share dashboards.');
    }
    const name = cleanName(input.name);
    const widgets = (input.widgets ?? []).map((w) => widgetWrite(w, false));
    assertWidgetCount(widgets.length);
    return runInPmContext(ctx, async (db) => {
        // One person's creates one after another, so the 50 a person's bound holds under concurrency.
        await DashboardRepository.lockCreatesOf(db, ctx, ctx.userId);
        // The creator's membership next, so a removal in flight either deletes what this writes or finds it never written.
        if (!(await PmMemberRepository.lockMembership(db, ctx, ctx.userId))) throw badRequest('Only an active member keeps dashboards.');
        if ((await DashboardRepository.countCreatedBy(db, ctx, ctx.userId)) >= DASHBOARD_LIMITS.perPerson) {
            throw new AppError(`A person keeps at most ${DASHBOARD_LIMITS.perPerson} dashboards.`, DASHBOARD_LIMIT, 409, true, { reason: DASHBOARD_LIMIT, limit: DASHBOARD_LIMITS.perPerson });
        }
        const created = await DashboardRepository.create(db, ctx, { name, visibility: input.visibility }, widgets);
        const id = created.id;
        await logEvent(db, ctx, {
            action: 'DASHBOARD_CREATED',
            entityType: 'Dashboard',
            entityId: id,
            details: `Saved ${input.visibility === 'SHARED' ? 'shared' : 'personal'} dashboard ${name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Dashboard', operation: 'created' },
            metadata: { visibility: input.visibility, ...widgetCounts(widgets) },
        });
        // Its creator is the caller, an active member: answered as written, no read back.
        return toDashboardData(created, ctx, new Set([ctx.userId]), await unseenBy(db, ctx));
    });
}

export interface UpdateDashboardInput {
    name?: string;
    visibility?: DashboardVisibilityName;
}

/** Rename, share or unshare: the creator only (`pm_analytics.share` for a shared one); `If-Match` optional, checked when sent. */
export async function updateDashboard(ctx: RequestContext, id: string, input: UpdateDashboardInput, expectedVersion: number | undefined): Promise<DashboardData> {
    await assertCanViewAnalytics(ctx);
    return runInPmContext(ctx, async (db) => {
        const row = await DashboardRepository.getReadable(db, ctx, id);
        if (!row) throw notFound('Dashboard not found');
        if (!mayChangeDashboard(ctx, row, input.visibility)) {
            const own = row.createdByUserId === ctx.userId;
            await refusePm(
                ctx,
                'Dashboard',
                row.id,
                own ? 'DASHBOARD_CHANGE_NOT_PERMITTED' : 'DASHBOARD_CHANGE_CREATOR_ONLY',
                own ? 'You do not have permission to share dashboards.' : 'Only the person who saved a dashboard can change it.',
            );
        }
        const data: { name?: string; visibility?: DashboardVisibilityName } = {};
        if (input.name !== undefined) data.name = cleanName(input.name);
        if (input.visibility !== undefined && input.visibility !== row.visibility) data.visibility = input.visibility;
        const changedFields = Object.keys(data);
        if (changedFields.length === 0) {
            if (expectedVersion !== undefined && expectedVersion !== row.version) await throwConflict(db, ctx, row.id);
            return readDashboard(db, ctx, row.id);
        }
        if (!(await DashboardRepository.updateVersioned(db, ctx, row.id, expectedVersion, data))) await throwConflict(db, ctx, row.id);
        await logEvent(db, ctx, {
            action: 'DASHBOARD_UPDATED',
            entityType: 'Dashboard',
            entityId: row.id,
            details: `Changed dashboard ${data.name ?? row.name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Dashboard', operation: 'updated', changedFields },
            metadata: { visibility: data.visibility ?? row.visibility },
        });
        return readDashboard(db, ctx, row.id);
    });
}

/**
 * Replace a dashboard's widgets (a layout change, a widget added, changed or
 * removed): the creator only, on the version the caller read (`If-Match`
 * required by the route), the whole list in one transaction. A widget keeps
 * its id when it was already on this dashboard.
 */
export async function setDashboardWidgets(ctx: RequestContext, id: string, widgets: DashboardWidgetInput[], expectedVersion: number | undefined): Promise<DashboardData> {
    await assertCanViewAnalytics(ctx);
    if (expectedVersion === undefined) {
        throw new AppError('Send the version you read in an If-Match header: a layout change must name it.', 'PRECONDITION_REQUIRED', 428);
    }
    assertWidgetCount(widgets.length);
    return runInPmContext(ctx, async (db) => {
        const row = await DashboardRepository.getReadable(db, ctx, id);
        if (!row) throw notFound('Dashboard not found');
        if (!mayChangeDashboard(ctx, row)) {
            const own = row.createdByUserId === ctx.userId;
            await refusePm(
                ctx,
                'Dashboard',
                row.id,
                own ? 'DASHBOARD_CHANGE_NOT_PERMITTED' : 'DASHBOARD_CHANGE_CREATOR_ONLY',
                own ? 'You do not have permission to change a shared dashboard.' : 'Only the person who saved a dashboard can change it.',
            );
        }
        const current = new Map(row.widgets.map((w) => [w.id, w.configJson]));
        const unseen = await unseenBy(db, ctx);
        const writes = widgets.map((w) => {
            const stored = w.id === undefined ? undefined : current.get(w.id);
            return widgetWrite(stored === undefined ? w : { ...w, config: withUnseenBack(w.config, stored, unseen) } as DashboardWidgetInput, stored !== undefined);
        });
        const ids = writes.map((w) => w.id).filter((x): x is string => !!x);
        if (new Set(ids).size !== ids.length) throw badRequest('A widget appears twice.');
        // The version claims the row: a concurrent layout write waits, then finds it moved.
        if (!(await DashboardRepository.updateVersioned(db, ctx, row.id, expectedVersion, {}))) await throwConflict(db, ctx, row.id);
        const written = await DashboardRepository.replaceWidgets(db, ctx, row.id, writes);
        await logEvent(db, ctx, {
            action: 'DASHBOARD_WIDGETS_SET',
            entityType: 'Dashboard',
            entityId: row.id,
            details: `Set the widgets of dashboard ${row.name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'DashboardWidget', operation: 'updated' },
            metadata: { visibility: row.visibility, ...widgetCounts(writes), previousWidgetCount: row.widgets.length },
        });
        // Only its creator changes it, so the caller, a member: answered as written, the version the claim left.
        return toDashboardData({ ...row, version: row.version + 1, updatedAt: new Date(), widgets: written }, ctx, new Set([ctx.userId]), unseen);
    });
}

/** Delete: the creator, or a module Admin for someone else's shared dashboard (`DASHBOARD_MODERATED`). */
export async function deleteDashboard(ctx: RequestContext, id: string): Promise<{ deleted: true; moderated: boolean }> {
    await assertCanViewAnalytics(ctx);
    return runInPmContext(ctx, async (db) => {
        const row = await DashboardRepository.getReadable(db, ctx, id);
        if (!row) throw notFound('Dashboard not found');
        const basis = dashboardDeleteBasis(ctx, row);
        if (!basis) {
            await refusePm(ctx, 'Dashboard', row.id, 'DASHBOARD_DELETE_CREATOR_OR_ADMIN', 'Only the person who saved a dashboard, or an Islestone admin for a shared one, can delete it.');
        }
        await DashboardRepository.delete(db, ctx, row.id);
        await logEvent(db, ctx, {
            action: basis === 'moderation' ? 'DASHBOARD_MODERATED' : 'DASHBOARD_DELETED',
            entityType: 'Dashboard',
            entityId: row.id,
            details: basis === 'moderation' ? `Removed a shared dashboard, ${row.name}, saved by another member` : `Deleted dashboard ${row.name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Dashboard', operation: 'deleted' },
            metadata: { visibility: row.visibility, createdByUserId: row.createdByUserId, widgetCount: row.widgets.length },
        });
        return { deleted: true as const, moderated: basis === 'moderation' };
    });
}

/**
 * A removed member's personal dashboards (Islestone's decision 280), in the
 * removal's transaction after the membership is locked; shared ones keep their
 * stamp and read "Created by a former member".
 */
export async function deletePersonalDashboardsOfRemovedMember(db: PrismaTx, ctx: RequestContext, membershipId: string, userId: string): Promise<number> {
    const deleted = await DashboardRepository.deletePersonalOf(db, ctx, userId);
    if (deleted > 0) {
        await logEvent(db, ctx, {
            action: 'DASHBOARDS_DELETED_ON_MEMBER_REMOVAL',
            entityType: 'TenantMembership',
            entityId: membershipId,
            details: `Deleted ${deleted} personal dashboard(s) of a member being removed`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Dashboard', operation: 'deleted' },
            metadata: { deletedCount: deleted },
        });
    }
    return deleted;
}
