/**
 * The PM module's Time totals (Islestone module A20b; Islestone's
 * `time-totals.ts`, same licensor; its ADR 0012 §6 and owner decisions 266,
 * 273, 274 and 275).
 *
 *   - **Who** (decisions 266 and 274): `pm_time.view` reads the totals;
 *     amounts only with `pm_time.rates`: NULL for anyone else, their own time
 *     included.
 *   - **Which entries**: finished entries dated in a window of at most 366
 *     days (400 `TIME_RANGE`), of every project the caller's role sees: for a
 *     role that sees the workspace, every project, deleted ones included (time
 *     stays with the project it was recorded in, decision 261), for a granted
 *     role only its projects.
 *   - **Totals**: one aggregate over `TimeEntry` grouped by project, person,
 *     item or week, at most 2,000 groups read one past and refused 422
 *     `TIME_TOTALS_TOO_LARGE` with the count, never cut. Not audited.
 *   - **Amounts** (decision 273): priced per entry by `timeAmounts` from the
 *     rate history, or from the frozen rate when the entry's week is
 *     approved; computed on read, never stored.
 *   - **The export** (A20d and A20g, decision 275): the entries behind the same
 *     filter as CSV or an Excel workbook, one row each, at most 50,000 (422 `TIME_EXPORT_TOO_LARGE`, never
 *     cut); rates and amounts only for `pm_time.rates`, a description only on
 *     the caller's own entries or for an approver. Audited `TIME_EXPORTED` with
 *     the format, the filter and the count.
 */
import { logEvent } from '@/app-layer/events/audit';
import { entryAmount, entryRate, timeAmounts, type RateBook } from '@/app-layer/domain/pm/billable-rate';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanViewTime, mayApproveTime, mayManageRates } from '@/app-layer/policies/pm/time';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TimeEntryRepository, type TotalsFilter } from '@/app-layer/repositories/pm/TimeEntryRepository';
import { TimesheetRepository } from '@/app-layer/repositories/pm/TimesheetRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { csvForLocale, toCsv } from '@/lib/csv/format-csv';
import { AppError, badRequest } from '@/lib/errors/types';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import { XLSX_CONTENT_TYPE } from '@/lib/xlsx/write-xlsx';
import { runInPmContext } from '@/lib/pm/db-context';
import type { TimeEntryItem } from '@/lib/pm/time/entries';
import { timeExportLines, timeExportTable, type TimeExportEntry, type TimeExportFormat, type TimeExportText } from '@/lib/pm/time/export';
import { timeExportWorkbook } from '@/lib/pm/time/export-xlsx';
import {
    TIME_TOTALS_LIMITS,
    type TimeTotalsData,
    type TimeTotalsFilter,
    type TimeTotalsGroup,
    type TimeTotalsGroupBy,
    type TimeTotalsSubject,
} from '@/lib/pm/time/totals';
import { dateKeyOf, dateOnlyValue, weekStartOf } from '@/lib/pm/time/week';

import { loadRateBookInTx } from './billable-rate';
import { itemsForTime } from './time-entry';
import { itemsOutOfSight } from './work-item-shared';

/** The key a deleted item's group carries. */
const DELETED_ITEM_KEY = 'deleted';

/** Days from `from` to `to`, both ends counted. */
function daysIn(from: string, to: string): number {
    return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/**
 * The repository filter of a request: the window checked (400 `TIME_RANGE`),
 * and the caller's grants when their role does not see the whole workspace.
 * `null` when the caller can see none of it (a project outside their grants).
 */
function repositoryFilter(filter: TimeTotalsFilter, v: ProjectVisibility): TotalsFilter | null {
    if (filter.to < filter.from) throw badRequest('The window ends before it starts.', { reason: 'TIME_RANGE' });
    if (daysIn(filter.from, filter.to) > TIME_TOTALS_LIMITS.rangeDays) {
        throw badRequest(`A window is at most ${TIME_TOTALS_LIMITS.rangeDays} days.`, { reason: 'TIME_RANGE', limit: TIME_TOTALS_LIMITS.rangeDays });
    }
    const base: TotalsFilter = {
        from: dateOnlyValue(filter.from),
        to: dateOnlyValue(filter.to),
        ...(filter.projectId ? { projectId: filter.projectId } : {}),
        ...(filter.userId ? { userId: filter.userId } : {}),
        ...(filter.billable !== undefined ? { billable: filter.billable } : {}),
    };
    if (v.kind === 'ALL') return base;
    if (filter.projectId) return v.projectIds.includes(filter.projectId) ? base : null;
    return { ...base, projectIds: v.projectIds };
}

/** The approved weeks the window's entries fall in, as `userId:Monday` (their rates are frozen, decision 273). */
async function approvedWeeks(db: PrismaTx, ctx: RequestContext, filter: TotalsFilter): Promise<Set<string>> {
    const take = TIME_TOTALS_LIMITS.approvedWeeksMax;
    const from = dateOnlyValue(weekStartOf(dateKeyOf(filter.from)));
    const rows = await TimesheetRepository.approvedWeeksIn(db, ctx, from, filter.to, filter.userId, take + 1);
    if (rows.length > take) {
        throw new AppError('Too many approved weeks in this window to price.', 'TIME_TOTALS_TOO_LARGE', 422, true, { reason: 'TIME_TOTALS_TOO_LARGE' });
    }
    return new Set(rows.map((r) => `${r.userId}:${dateKeyOf(r.weekStart)}`));
}

function isApproved(weeks: ReadonlySet<string>, userId: string, workDate: string): boolean {
    return weeks.has(`${userId}:${weekStartOf(workDate)}`);
}

/** The money a rates holder is shown: the currency, the rate book and the approved weeks. */
async function pricing(db: PrismaTx, ctx: RequestContext, filter: TotalsFilter): Promise<{ currency: string | null; book: RateBook; approved: Set<string> }> {
    const settings = await TimesheetRepository.settings(db, ctx);
    const book = await loadRateBookInTx(db, ctx, filter.to);
    const approved = await approvedWeeks(db, ctx, filter);
    return { currency: settings?.currency ?? null, book, approved };
}

function itemSubject(item: TimeEntryItem): TimeTotalsSubject {
    return { kind: 'item', item: item.kind === 'visible' ? { kind: 'visible', id: item.id, key: item.key, title: item.title } : item };
}

// ─── Totals ─────────────────────────────────────────────────────────

/** Time totals over a window, grouped (`pm_time.view`; amounts for `pm_time.rates`). */
export async function getTimeTotals(ctx: RequestContext, input: { filter: TimeTotalsFilter; groupBy: TimeTotalsGroupBy }): Promise<TimeTotalsData> {
    await assertCanViewTime(ctx);
    const rates = mayManageRates(ctx);
    const { filter, groupBy } = input;
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const f = repositoryFilter(filter, v);
        const empty: TimeTotalsData = {
            filter,
            groupBy,
            groups: [],
            total: { minutes: 0, billableMinutes: 0, entries: 0, amountMinor: rates ? 0 : null, noRateMinutes: rates ? 0 : null },
            currency: null,
            viewer: { rates },
        };
        if (!f) return empty;
        const rows = await TimeEntryRepository.totals(db, ctx, f, groupBy, TIME_TOTALS_LIMITS.groupsMax + 1);
        if (rows.length > TIME_TOTALS_LIMITS.groupsMax) {
            const count = await TimeEntryRepository.countTotalsGroups(db, ctx, f, groupBy);
            throw new AppError(`This window holds ${count} groups; narrow it to at most ${TIME_TOTALS_LIMITS.groupsMax}.`, 'TIME_TOTALS_TOO_LARGE', 422, true, {
                reason: 'TIME_TOTALS_TOO_LARGE',
                limit: TIME_TOTALS_LIMITS.groupsMax,
                count,
            });
        }
        const subjects = await subjectsOf(db, ctx, v, groupBy, rows.map((r) => r.key));
        let money: Map<string, { amountMinor: number; noRateMinutes: number }> | null = null;
        let currency: string | null = null;
        if (rates && rows.some((r) => r.billable > 0)) {
            const p = await pricing(db, ctx, f);
            currency = p.currency;
            const lines = await TimeEntryRepository.amountLines(db, ctx, f, groupBy);
            money = timeAmounts(
                p.book,
                lines.map((l) => {
                    const workDate = dateKeyOf(l.workDate);
                    return {
                        key: l.key ?? DELETED_ITEM_KEY,
                        projectId: l.projectId,
                        userId: l.userId,
                        workDate,
                        minutes: l.minutes,
                        count: l.count,
                        billable: true,
                        approved: isApproved(p.approved, l.userId, workDate),
                        frozenRateMinor: l.frozenRateMinor,
                        frozenRateLevel: l.frozenRateLevel,
                    };
                }),
            );
        } else if (rates) {
            currency = (await TimesheetRepository.settings(db, ctx))?.currency ?? null;
        }
        const groups: TimeTotalsGroup[] = rows.map((r, i) => {
            const key = r.key ?? DELETED_ITEM_KEY;
            const m = money?.get(key);
            const subject = subjects.get(key)!;
            return {
                // An item moved to a project the reader does not see goes by its place here, not by its id (8.4b).
                key: subject.kind === 'item' && subject.item.kind === 'hidden' ? `hidden-${i}` : key,
                subject,
                minutes: r.minutes,
                billableMinutes: r.billable,
                entries: r.entries,
                amountMinor: rates ? (m?.amountMinor ?? 0) : null,
                noRateMinutes: rates ? (m?.noRateMinutes ?? 0) : null,
            };
        });
        const sum = (pick: (g: TimeTotalsGroup) => number | null) => groups.reduce((s, g) => s + (pick(g) ?? 0), 0);
        return {
            filter,
            groupBy,
            groups,
            total: {
                minutes: sum((g) => g.minutes),
                billableMinutes: sum((g) => g.billableMinutes),
                entries: sum((g) => g.entries),
                amountMinor: rates ? sum((g) => g.amountMinor) : null,
                noRateMinutes: rates ? sum((g) => g.noRateMinutes) : null,
            },
            currency,
            viewer: { rates },
        };
    });
}

/** What each group is: a project (deleted ones and tombstones too), a person, an item or a week. */
async function subjectsOf(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, groupBy: TimeTotalsGroupBy, keys: ReadonlyArray<string | null>): Promise<Map<string, TimeTotalsSubject>> {
    const out = new Map<string, TimeTotalsSubject>();
    const ids = keys.filter((k): k is string => k !== null);
    switch (groupBy) {
        case 'project': {
            for (const p of await ProjectRepository.labelsForTime(db, ctx, ids)) {
                out.set(p.id, { kind: 'project', projectId: p.id, name: p.name, keyPrefix: p.keyPrefix, teamId: p.teamId, deleted: p.deletedAt !== null });
            }
            break;
        }
        case 'person': {
            const people = await TimeEntryRepository.peopleOf(db, ctx, ids);
            for (const id of ids) out.set(id, { kind: 'person', userId: id, name: people.get(id) ?? null });
            break;
        }
        case 'item': {
            // At most `groupsMax` items.
            const itemAt = await itemsForTime(db, ctx, v, ids);
            for (const id of ids) out.set(id, itemSubject(itemAt(id)));
            if (keys.includes(null)) out.set(DELETED_ITEM_KEY, itemSubject({ kind: 'deleted' }));
            break;
        }
        case 'week':
            for (const id of ids) out.set(id, { kind: 'week', weekStart: id });
            break;
    }
    return out;
}

// ─── The export ─────────────────────────────────────────────────────

/** An export reads and prices up to 50,000 entries in one transaction, so it may take longer than a page's read. */
const EXPORT_TX_TIMEOUT_MS = 30_000;

export interface TimeExportFile {
    filename: string;
    contentType: string;
    /** The CSV's text or the workbook's bytes. */
    body: string | Uint8Array<ArrayBuffer>;
    rows: number;
}

/** The entries behind Time totals' filter as CSV or an Excel workbook, in the exporter's language (`pm_time.view`). Audited. */
export async function exportTimeEntries(ctx: RequestContext, input: { filter: TimeTotalsFilter; format: TimeExportFormat; locale: string }): Promise<TimeExportFile> {
    await assertCanViewTime(ctx);
    const { filter, format, locale } = input;
    const rates = mayManageRates(ctx);
    const everyDescription = mayApproveTime(ctx);
    const t = await workspaceTranslator(locale, 'modules.pm.time');
    const built = await runInPmContext(
        ctx,
        async (db) => {
            const v = await visibleProjects(ctx, db);
            const f = repositoryFilter(filter, v);
            const rows = f ? await TimeEntryRepository.forExport(db, ctx, f, TIME_TOTALS_LIMITS.exportRowsMax + 1) : [];
            if (rows.length > TIME_TOTALS_LIMITS.exportRowsMax) {
                throw new AppError(`An export holds at most ${TIME_TOTALS_LIMITS.exportRowsMax} entries; narrow the filter.`, 'TIME_EXPORT_TOO_LARGE', 422, true, {
                    reason: 'TIME_EXPORT_TOO_LARGE',
                    limit: TIME_TOTALS_LIMITS.exportRowsMax,
                });
            }
            const projects = new Map((await ProjectRepository.labelsForTime(db, ctx, [...new Set(rows.map((r) => r.projectId))])).map((p) => [p.id, p.keyPrefix]));
            const people = await TimeEntryRepository.peopleOf(db, ctx, [...new Set(rows.map((r) => r.userId))]);
            const itemIds = [...new Set(rows.flatMap((r) => (r.workItemId ? [r.workItemId] : [])))];
            const items = new Map((await WorkItemRepository.keyTitlesByIds(db, ctx, v, itemIds)).map((i) => [i.id, i]));
            // Moved to a project the reader does not see: the words beside the time go with the item (8.4b, `entriesFor`).
            const outside = await itemsOutOfSight(db, ctx, v, itemIds.filter((id) => !items.has(id)));
            // The rate book is read only when something is priced; the currency heads the columns either way.
            const money = rates && f && rows.some((r) => r.billable) ? await pricing(db, ctx, f) : null;
            const currency = !rates ? null : money ? money.currency : ((await TimesheetRepository.settings(db, ctx))?.currency ?? null);
            const entries = rows.map((r): TimeExportEntry => {
                const workDate = dateKeyOf(r.workDate);
                const item = r.workItemId ? items.get(r.workItemId) : undefined;
                const hidden = r.workItemId !== null && outside.has(r.workItemId);
                const minutes = r.minutes ?? 0;
                const priced = money && {
                    projectId: r.projectId,
                    userId: r.userId,
                    workDate,
                    minutes,
                    billable: r.billable,
                    approved: isApproved(money.approved, r.userId, workDate),
                    frozenRateMinor: r.frozenRateMinor,
                    frozenRateLevel: r.frozenRateLevel,
                };
                return {
                    workDate,
                    personName: people.get(r.userId) ?? null,
                    projectKey: projects.get(r.projectId) ?? '',
                    itemLabel: item ? formatKey(item.keyPrefix, item.number) : hidden ? t('hiddenItem') : t('deletedItem'),
                    title: item?.title ?? null,
                    minutes,
                    billable: r.billable,
                    rateMinor: priced ? (entryRate(money.book, priced)?.hourlyRateMinor ?? null) : null,
                    amountMinor: priced ? entryAmount(money.book, priced) : null,
                    description: !hidden && (r.userId === ctx.userId || everyDescription) ? r.description : null,
                };
            });
            await logEvent(db, ctx, {
                action: 'TIME_EXPORTED',
                entityType: 'TimeEntry',
                entityId: ctx.tenantId,
                details: `Exported ${entries.length} time entries as ${format.toUpperCase()}`,
                detailsJson: { category: 'data_lifecycle', operation: 'exported', recordCount: entries.length, model: 'TimeEntry' },
                // The format, the filter and the count, never what an entry says.
                metadata: { format, from: filter.from, to: filter.to, projectId: filter.projectId ?? null, userId: filter.userId ?? null, billable: filter.billable ?? null, rows: entries.length, rates: currency !== null },
            });
            return { entries, currency };
        },
        { timeout: EXPORT_TX_TIMEOUT_MS },
    );
    const text: TimeExportText = (key, values) => t(`export.${key}`, values);
    const table = timeExportTable(built.entries, built.currency, text);
    return {
        filename: `time-entries-${filter.from}-to-${filter.to}.${format}`,
        rows: built.entries.length,
        ...(format === 'csv'
            ? { contentType: 'text/csv; charset=utf-8', body: csvForLocale(toCsv(timeExportLines(table)), locale) }
            : { contentType: XLSX_CONTENT_TYPE, body: await timeExportWorkbook(table, t('export.sheet')) }),
    };
}
