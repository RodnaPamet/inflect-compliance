/**
 * The PM module's timesheets and their approval (Islestone module A20a;
 * Islestone's `usecases/timesheet.ts`, its sub-phase 3.4c, ADR 0012 §5 and owner
 * decisions 256, 268 to 270, 273, 276 and 278, same licensor). The only writer of
 * `Timesheet` and `TenantTimeSettings`.
 *
 *   - **Off by default** (decision 268): the module's Owners and Admins
 *     (`pm_admin.manage`) turn on "Timesheets need approval". Turning it off
 *     leaves submitted weeks as they are: they can still be decided, and taken
 *     back.
 *   - **A week** is Monday to Sunday by each entry's date; its row names the
 *     Monday. No row is a week not submitted.
 *   - **Submit, Approve, Return** (decision 256). A person submits their own
 *     week (`pm_time.track`), not one that starts after today and not while one
 *     of its timers is on; whoever holds `pm_time.approve` approves or returns
 *     it, never their own (decision 269: an audited 403 `OWN_TIMESHEET`). The
 *     person takes a submitted week back until it is decided (WITHDRAWN); an
 *     approved week is reopened with an explanation (RETURNED again).
 *   - **The freeze** (decision 270) is the trigger `time_entry_week_frozen`:
 *     SUBMITTED and APPROVED weeks' entries do not change. Every act here takes
 *     the week's advisory lock first (`lockWeeks`, the key the entry writes
 *     take), then the row `FOR UPDATE`, and claims the row with one conditional
 *     update naming the statuses it starts from and the version it read.
 *   - **Rates** (A20b; decision 273): an approval stamps each billable entry's
 *     rate on it, a reopening clears it.
 *   - **A person's act only** (decision 278): never an API key, an agent or a
 *     job (an audited 403 `NOT_A_PERSON`).
 *   - **Bells** (decision 276) ring after the commit (`./bells.ts`): whoever
 *     approves on a submit; the person on a return or a reopening (with an
 *     immediate email) and an approval. Audit entries and bells carry numbers,
 *     dates and ids, never the explanation.
 */
import { resolveRate } from '@/app-layer/domain/pm/billable-rate';
import { logEvent } from '@/app-layer/events/audit';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import {
    assertCanApproveTime,
    assertCanDecideTime,
    assertCanManageRates,
    assertCanManageTimeSettings,
    assertCanReadTimeSettings,
    assertCanRecordTime,
    assertCanTrackTime,
    mayApproveTime,
    mayDecideTime,
    mayManageRates,
    mayManageTimeSettings,
    mayRecordTime,
} from '@/app-layer/policies/pm/time';
import { BillableRateRepository } from '@/app-layer/repositories/pm/BillableRateRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { RecipientListRepository } from '@/app-layer/repositories/pm/RecipientListRepository';
import { TimeEntryRepository, WEEK_ENTRIES_TAKE } from '@/app-layer/repositories/pm/TimeEntryRepository';
import { DECIDED_TIMESHEET_ORDER, PENDING_TIMESHEET_ORDER, TimesheetRepository, type TimesheetRow } from '@/app-layer/repositories/pm/TimesheetRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { SubmitTimesheetInput, TimeSettingsInput, TimesheetExplanationInput, TimesheetListQuery } from '@/app-layer/schemas/pm/timesheet.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { computeKeysetPage, decodeCursor, InvalidCursorError } from '@/lib/pm/pagination';
import type { TimeEntryItem } from '@/lib/pm/time/entries';
import { isCurrencyCode } from '@/lib/pm/time/money';
import {
    TIMESHEET_LIMITS,
    isFrozenStatus,
    type TimeSettingsData,
    type TimesheetData,
    type TimesheetDetailData,
    type TimesheetListData,
    type TimesheetWeekData,
} from '@/lib/pm/time/timesheets';
import { addDays, dateKeyOf, dateOnlyValue, weekDays, weekStartOf } from '@/lib/pm/time/week';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { loadWeekRateBookInTx } from './billable-rate';
import { dueToday, ringTimesheetDecided, ringTimesheetSubmitted } from './bells';
import { pmGate, refusePm } from './policy';
import { itemFor, itemOf, lockWeeks, toEntryData } from './time-entry';

// ─── Shapes and refusals ────────────────────────────────────────────

type Names = ReadonlyMap<string, { name: string | null }>;

function toTimesheetData(row: TimesheetRow, names: Names = new Map()): TimesheetData {
    return {
        id: row.id,
        userId: row.userId,
        weekStart: dateKeyOf(row.weekStart),
        status: row.status,
        submittedAt: row.submittedAt.toISOString(),
        decidedAt: row.decidedAt?.toISOString() ?? null,
        decidedByUserId: row.decidedByUserId,
        decidedByName: row.decidedByUserId ? (names.get(row.decidedByUserId)?.name ?? null) : null,
        returnExplanation: row.returnExplanation,
        version: row.version,
    };
}

function versionConflict(current: TimesheetRow): ConflictError {
    return new ConflictError('The timesheet changed since you read it.', { reason: 'VERSION_CONFLICT', version: current.version, timesheet: toTimesheetData(current) });
}

function timesheetNotFound(): never {
    throw notFound('Timesheet not found');
}

/** Today in `NOTIFICATIONS_TZ`, through the clock seam: a week starting after it is not submitted. */
const today = (): string => dateKeyOf(dueToday());

/** The explanation stored: sanitised, trimmed, 1 to 2,000 characters of plaintext. */
function explanationOf(raw: string): string {
    const clean = sanitizePlainText(raw).trim();
    if (clean.length === 0) throw badRequest('Say why: an explanation is required.', { reason: 'TIMESHEET_EXPLANATION_REQUIRED' });
    if (clean.length > TIMESHEET_LIMITS.explanationMax) {
        throw badRequest(`An explanation is at most ${TIMESHEET_LIMITS.explanationMax} characters.`, { reason: 'TIMESHEET_EXPLANATION_LENGTH' });
    }
    return clean;
}

/** The row again, after a write to it in this transaction. */
async function reread(db: PrismaTx, ctx: RequestContext, id: string): Promise<TimesheetRow> {
    return (await TimesheetRepository.get(db, ctx, id)) ?? timesheetNotFound();
}

async function auditTimesheet(
    db: PrismaTx,
    ctx: RequestContext,
    action: 'TIMESHEET_SUBMITTED' | 'TIMESHEET_WITHDRAWN' | 'TIMESHEET_APPROVED' | 'TIMESHEET_RETURNED' | 'TIMESHEET_REOPENED',
    row: Pick<TimesheetRow, 'id' | 'userId' | 'weekStart'>,
    fromStatus: string | null,
    toStatus: string,
    details: string,
    metadata: Record<string, unknown> = {},
): Promise<void> {
    await logEvent(db, ctx, {
        action,
        entityType: 'Timesheet',
        entityId: row.id,
        details,
        detailsJson: { category: 'status_change', entityName: 'Timesheet', fromStatus, toStatus },
        // The week, the person and numbers: never the explanation.
        metadata: { userId: row.userId, weekStart: dateKeyOf(row.weekStart), ...metadata },
    });
}

// ─── Settings ───────────────────────────────────────────────────────

/** The workspace's time tracking settings (`pm_time.view`). */
export async function getTimeSettings(ctx: RequestContext): Promise<TimeSettingsData> {
    await assertCanReadTimeSettings(ctx);
    return runInPmContext(ctx, async (db) => settingsData(ctx, await TimesheetRepository.settings(db, ctx)));
}

function settingsData(ctx: RequestContext, row: { approvalRequired: boolean; approvalRecipientListId: string | null; currency: string | null; version: number } | null): TimeSettingsData {
    const manage = mayManageTimeSettings(ctx);
    return {
        approvalRequired: row?.approvalRequired ?? false,
        approvalRecipientListId: row?.approvalRecipientListId ?? null,
        currency: row?.currency ?? null,
        version: row?.version ?? 0,
        viewer: { manage, currency: manage && mayManageRates(ctx) },
    };
}

/**
 * Change the settings (`pm_admin.manage`; decision 268). `If-Match` optional; a
 * list must be a live list of the workspace itself. The currency (A20b;
 * decision 273) also asks `pm_time.rates`, and is not changed while a rate
 * exists (409 `CURRENCY_IN_USE`). Audited `TIME_SETTINGS_SET` naming the fields;
 * an unchanged save writes nothing.
 */
export async function setTimeSettings(ctx: RequestContext, input: TimeSettingsInput, expectedVersion?: number): Promise<TimeSettingsData> {
    await assertCanManageTimeSettings(ctx);
    if (input.currency !== undefined) {
        // Money is the rate holders' (decision 274), whatever else the save changes.
        await assertCanManageRates(ctx);
        if (input.currency !== null && !isCurrencyCode(input.currency)) throw badRequest('Name an ISO 4217 currency, such as EUR.', { reason: 'CURRENCY_UNKNOWN' });
    }
    return runInPmContext(ctx, async (db) => {
        await TimesheetRepository.lockSettings(db, ctx);
        const before = await TimesheetRepository.settings(db, ctx);
        const current = {
            approvalRequired: before?.approvalRequired ?? false,
            approvalRecipientListId: before?.approvalRecipientListId ?? null,
            currency: before?.currency ?? null,
        };
        const currentVersion = before?.version ?? 0;
        if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
            throw new ConflictError('The settings changed since you read them.', { reason: 'VERSION_CONFLICT', version: currentVersion });
        }
        const next = {
            approvalRequired: input.approvalRequired ?? current.approvalRequired,
            approvalRecipientListId: input.approvalRecipientListId === undefined ? current.approvalRecipientListId : input.approvalRecipientListId,
            currency: input.currency === undefined ? current.currency : input.currency,
        };
        if (next.approvalRecipientListId && next.approvalRecipientListId !== current.approvalRecipientListId) {
            const list = await RecipientListRepository.getById(db, ctx, next.approvalRecipientListId);
            if (!list || list.projectId !== null || list.archivedAt !== null) {
                throw badRequest('Name a live recipient list of the workspace.', { reason: 'RECIPIENT_LIST_UNKNOWN' });
            }
        }
        if (next.currency !== current.currency && (await BillableRateRepository.any(db, ctx))) {
            throw new ConflictError('The currency is not changed while rates exist in it.', { reason: 'CURRENCY_IN_USE' });
        }
        const changed = (Object.keys(next) as Array<keyof typeof next>).filter((k) => next[k] !== current[k]);
        if (changed.length > 0) {
            const count = await TimesheetRepository.writeSettings(db, ctx, next, before ? currentVersion : undefined, before !== null);
            if (count === 0) throw new ConflictError('The settings changed since you read them.', { reason: 'VERSION_CONFLICT' });
            await logEvent(db, ctx, {
                action: 'TIME_SETTINGS_SET',
                entityType: 'TenantTimeSettings',
                entityId: ctx.tenantId,
                details: `Changed the time tracking settings (${changed.join(', ')})`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'TenantTimeSettings', operation: 'updated', changedFields: changed },
                metadata: next,
            });
        }
        return settingsData(ctx, await TimesheetRepository.settings(db, ctx));
    });
}

// ─── The person's acts ──────────────────────────────────────────────

/**
 * Submit one's own week (decisions 256, 268): approval on (409
 * `APPROVAL_OFF`), the week not starting after today (400 `WEEK_IN_FUTURE`),
 * no timer of it on (409 `TIMER_ON_IN_WEEK`), not already submitted or
 * approved; from no row, RETURNED or WITHDRAWN. An empty week is allowed.
 */
export async function submitTimesheet(ctx: RequestContext, input: SubmitTimesheetInput): Promise<TimesheetWeekData> {
    await assertCanRecordTime(ctx);
    const weekStart = weekStartOf(input.week);
    if (weekStart > today()) throw badRequest('A week is submitted once it has begun.', { reason: 'WEEK_IN_FUTURE' });
    const now = new Date();
    return runInPmContext(ctx, async (db) => {
        const settings = await TimesheetRepository.settings(db, ctx);
        if (!settings?.approvalRequired) throw new ConflictError('Timesheets are not approved in this workspace.', { reason: 'APPROVAL_OFF' });
        await lockWeeks(db, ctx, ctx.userId, [weekStart]);
        const existing = await TimesheetRepository.forWeek(db, ctx, ctx.userId, dateOnlyValue(weekStart));
        if (existing) await TimesheetRepository.lock(db, ctx, existing.id);
        if (existing?.status === 'SUBMITTED') throw new ConflictError('This week is already submitted.', { reason: 'TIMESHEET_SUBMITTED' });
        if (existing?.status === 'APPROVED') throw new ConflictError('This week is approved.', { reason: 'TIMESHEET_APPROVED' });
        const { timerOn, ...sums } = await TimeEntryRepository.weekSums(db, ctx, ctx.userId, dateOnlyValue(weekStart), dateOnlyValue(addDays(weekStart, 6)));
        if (timerOn) throw new ConflictError('Stop the timer counting in this week before you submit it.', { reason: 'TIMER_ON_IN_WEEK' });
        let row: TimesheetRow;
        if (existing) {
            const count = await TimesheetRepository.claim(db, ctx, existing.id, ['RETURNED', 'WITHDRAWN'], existing.version, {
                status: 'SUBMITTED',
                submittedAt: now,
                decidedAt: null,
                decidedByUserId: null,
                returnExplanation: null,
            });
            row = await reread(db, ctx, existing.id);
            if (count === 0) throw versionConflict(row);
        } else {
            row = await TimesheetRepository.createSubmitted(db, ctx, ctx.userId, dateOnlyValue(weekStart), now);
        }
        await auditTimesheet(db, ctx, 'TIMESHEET_SUBMITTED', row, existing?.status ?? null, 'SUBMITTED', `Submitted the timesheet for the week of ${weekStart}`, sums);
        ringTimesheetSubmitted(db, ctx, { id: row.id, version: row.version, weekStart, userId: ctx.userId });
        return {
            userId: ctx.userId,
            weekStart,
            approvalRequired: true,
            timesheet: toTimesheetData(row),
            frozen: true,
            timerOn: false,
            sums,
            viewer: { submit: false, withdraw: true, edit: false },
        };
    });
}

/** Take one's own submitted week back before it is decided (WITHDRAWN). `If-Match` optional. */
export async function withdrawTimesheet(ctx: RequestContext, id: string, expectedVersion?: number): Promise<TimesheetData> {
    await assertCanRecordTime(ctx);
    return runInPmContext(ctx, async (db) => {
        const found = await TimesheetRepository.get(db, ctx, id);
        // Another person's week is not the caller's to take back: the same 404 as a missing one.
        if (!found || found.userId !== ctx.userId) timesheetNotFound();
        await lockWeeks(db, ctx, found.userId, [dateKeyOf(found.weekStart)]);
        await TimesheetRepository.lock(db, ctx, id);
        const current = await reread(db, ctx, id);
        if (current.status !== 'SUBMITTED') {
            throw new ConflictError('Only a submitted week that is not yet decided is taken back.', { reason: 'TIMESHEET_NOT_SUBMITTED', status: current.status });
        }
        if (expectedVersion !== undefined && expectedVersion !== current.version) throw versionConflict(current);
        const count = await TimesheetRepository.claim(db, ctx, id, ['SUBMITTED'], current.version, { status: 'WITHDRAWN', decidedAt: null, decidedByUserId: null, returnExplanation: null });
        const after = await reread(db, ctx, id);
        if (count === 0) throw versionConflict(after);
        await auditTimesheet(db, ctx, 'TIMESHEET_WITHDRAWN', after, 'SUBMITTED', 'WITHDRAWN', `Took back the timesheet for the week of ${dateKeyOf(after.weekStart)}`);
        return toTimesheetData(after);
    });
}

// ─── The approver's acts ────────────────────────────────────────────

/**
 * Freeze the rates of a week being approved (A20b; decision 273): each billable
 * finished entry takes the rate the cascade resolves on its date now, stamped on
 * it; an entry with no rate stays unstamped, and reads "No rate" for as long as
 * the week stays approved. Returns how many were stamped.
 */
async function stampWeekRates(db: PrismaTx, ctx: RequestContext, userId: string, from: Date, to: Date): Promise<number> {
    const entries = (await TimeEntryRepository.listForPerson(db, ctx, userId, from, to)).filter((e) => e.billable && e.minutes !== null);
    if (entries.length === 0) return 0;
    const book = await loadWeekRateBookInTx(db, ctx, userId, [...new Set(entries.map((e) => e.projectId))], to);
    const stamps = entries.flatMap((e) => {
        const rate = resolveRate(book, { projectId: e.projectId, userId, workDate: dateKeyOf(e.workDate) });
        return rate ? [{ id: e.id, hourlyRateMinor: rate.hourlyRateMinor, level: rate.level }] : [];
    });
    return TimeEntryRepository.stampFrozenRates(db, ctx, userId, from, to, stamps);
}

const DECISIONS = {
    approve: { from: 'SUBMITTED', to: 'APPROVED', action: 'TIMESHEET_APPROVED', notFrom: 'TIMESHEET_NOT_SUBMITTED', said: 'Approved', outcome: 'approved' },
    return: { from: 'SUBMITTED', to: 'RETURNED', action: 'TIMESHEET_RETURNED', notFrom: 'TIMESHEET_NOT_SUBMITTED', said: 'Returned', outcome: 'returned' },
    reopen: { from: 'APPROVED', to: 'RETURNED', action: 'TIMESHEET_REOPENED', notFrom: 'TIMESHEET_NOT_APPROVED', said: 'Reopened', outcome: 'reopened' },
} as const;

async function decide(ctx: RequestContext, id: string, verb: keyof typeof DECISIONS, rawExplanation: string | null, expectedVersion?: number): Promise<TimesheetData> {
    await assertCanDecideTime(ctx, id);
    const rule = DECISIONS[verb];
    const explanation = rawExplanation === null ? null : explanationOf(rawExplanation);
    const now = new Date();
    const decided = await runInPmContext(ctx, async (db) => {
        const found = await TimesheetRepository.get(db, ctx, id);
        if (!found) timesheetNotFound();
        // Nobody decides their own week: refused, and audited, after this transaction, before any lock.
        if (found.userId === ctx.userId) return null;
        await lockWeeks(db, ctx, found.userId, [dateKeyOf(found.weekStart)]);
        await TimesheetRepository.lock(db, ctx, id);
        const current = await reread(db, ctx, id);
        if (current.status !== rule.from) {
            const details = { reason: rule.notFrom, status: current.status };
            if (rule.from === 'SUBMITTED') throw new ConflictError('Only a submitted week is decided.', details);
            throw new ConflictError('Only an approved week is reopened.', details);
        }
        if (expectedVersion !== undefined && expectedVersion !== current.version) throw versionConflict(current);
        const count = await TimesheetRepository.claim(db, ctx, id, [rule.from], current.version, {
            status: rule.to,
            decidedAt: now,
            decidedByUserId: ctx.userId,
            returnExplanation: explanation,
        });
        const after = await reread(db, ctx, id);
        if (count === 0) throw versionConflict(after);
        const weekStart = dateKeyOf(after.weekStart);
        const weekEnd = dateOnlyValue(addDays(weekStart, 6));
        const { minutes, billableMinutes, entries } = await TimeEntryRepository.weekSums(db, ctx, after.userId, after.weekStart, weekEnd);
        // The rates (decision 273): an approval freezes each billable entry's rate, a reopening clears them. A
        // week with no billable time has none: no more reads.
        const rates: Record<string, number> = {};
        if (verb === 'approve') rates.frozenRates = billableMinutes > 0 ? await stampWeekRates(db, ctx, after.userId, after.weekStart, weekEnd) : 0;
        if (verb === 'reopen') rates.clearedRates = billableMinutes > 0 ? await TimeEntryRepository.clearFrozenRates(db, ctx, after.userId, after.weekStart, weekEnd) : 0;
        await auditTimesheet(db, ctx, rule.action, after, rule.from, rule.to, `${rule.said} the timesheet for the week of ${weekStart}`, { minutes, billableMinutes, entries, ...rates });
        ringTimesheetDecided(db, ctx, { id, version: after.version, weekStart, userId: after.userId }, rule.outcome);
        return toTimesheetData(after);
    });
    return decided ?? refusePm(ctx, 'Timesheet', id, 'OWN_TIMESHEET', 'Nobody decides their own timesheet; another approver does.');
}

/** Approve a member's submitted week (`pm_time.approve`, never one's own). */
export function approveTimesheet(ctx: RequestContext, id: string, expectedVersion?: number): Promise<TimesheetData> {
    return decide(ctx, id, 'approve', null, expectedVersion);
}

/** Return a member's submitted week with an explanation (decision 270). */
export function returnTimesheet(ctx: RequestContext, id: string, input: TimesheetExplanationInput, expectedVersion?: number): Promise<TimesheetData> {
    return decide(ctx, id, 'return', input.explanation, expectedVersion);
}

/** Reopen a member's approved week with an explanation (decision 270): RETURNED again, audited and told to its person. */
export function reopenTimesheet(ctx: RequestContext, id: string, input: TimesheetExplanationInput, expectedVersion?: number): Promise<TimesheetData> {
    return decide(ctx, id, 'reopen', input.explanation, expectedVersion);
}

// ─── Reads ──────────────────────────────────────────────────────────

/**
 * A person's week as My time's status line reads it: the settings' switch,
 * the row (none: not submitted), the sums and whether a timer counts in it,
 * and what the caller may do. One's own under `pm_time.track`; another member's
 * with `pm_time.approve` (decision 266, as the week's read).
 */
export async function getTimesheetWeek(ctx: RequestContext, input: { week: string; userId?: string }): Promise<TimesheetWeekData> {
    const userId = input.userId ?? ctx.userId;
    const own = userId === ctx.userId;
    if (own) {
        await assertCanTrackTime(ctx);
    } else {
        await pmGate(ctx);
        if (!mayApproveTime(ctx)) await refusePm(ctx, 'Timesheet', userId, 'TIME_APPROVE_REQUIRED', "Another member's week is read by whoever approves weeks.");
    }
    const weekStart = weekStartOf(input.week);
    const started = weekStart <= today();
    return runInPmContext(ctx, async (db) => {
        const settings = await TimesheetRepository.settings(db, ctx);
        const row = await TimesheetRepository.forWeek(db, ctx, userId, dateOnlyValue(weekStart));
        const { timerOn, ...sums } = await TimeEntryRepository.weekSums(db, ctx, userId, dateOnlyValue(weekStart), dateOnlyValue(addDays(weekStart, 6)));
        const names = await PmMemberRepository.contactsOf(db, ctx, row?.decidedByUserId ? [row.decidedByUserId] : []);
        const approvalRequired = settings?.approvalRequired ?? false;
        const frozen = isFrozenStatus(row?.status);
        const acts = own && mayRecordTime(ctx);
        return {
            userId,
            weekStart,
            approvalRequired,
            timesheet: row ? toTimesheetData(row, names) : null,
            frozen,
            timerOn,
            sums,
            viewer: {
                submit: acts && approvalRequired && started && !frozen && !timerOn,
                withdraw: acts && row?.status === 'SUBMITTED',
                edit: acts && !frozen,
            },
        };
    });
}

/**
 * The weeks waiting for a decision (oldest first) or decided in the last 12
 * weeks (newest first), 50 a page, each with its person, sums and who
 * decided (`pm_time.approve`).
 */
export async function listTimesheets(ctx: RequestContext, input: TimesheetListQuery): Promise<TimesheetListData> {
    await assertCanApproveTime(ctx);
    const order = input.status === 'SUBMITTED' ? PENDING_TIMESHEET_ORDER : DECIDED_TIMESHEET_ORDER;
    let cursor;
    try {
        cursor = input.cursor ? decodeCursor(input.cursor, order) : undefined;
    } catch (err) {
        if (err instanceof InvalidCursorError) throw badRequest('That page cursor is not valid.', { reason: 'INVALID_CURSOR' });
        throw err;
    }
    const since = dateOnlyValue(addDays(weekStartOf(today()), -7 * (TIMESHEET_LIMITS.decidedWeeks - 1)));
    return runInPmContext(ctx, async (db) => {
        const rows = await TimesheetRepository.page(db, ctx, input.status === 'SUBMITTED' ? { kind: 'SUBMITTED' } : { kind: 'DECIDED', since }, { limit: TIMESHEET_LIMITS.page, cursor });
        const page = computeKeysetPage(rows, TIMESHEET_LIMITS.page, order);
        const sums = await TimeEntryRepository.sumsForWeeks(db, ctx, page.items.map((r) => ({ userId: r.userId, weekStart: r.weekStart })));
        const names = await PmMemberRepository.contactsOf(db, ctx, page.items.flatMap((r) => r.decidedByUserId ?? []));
        return {
            rows: page.items.map((r) => ({
                ...toTimesheetData(r, names),
                personName: r.user.name,
                sums: sums.get(`${r.userId}:${dateKeyOf(r.weekStart)}`) ?? { minutes: 0, billableMinutes: 0, entries: 0 },
            })),
            pageInfo: page.pageInfo,
        };
    });
}

/**
 * One member's submitted or decided week with its entries, read-only
 * (`pm_time.approve`), and what the caller may do with it (decision 266).
 */
export async function getTimesheet(ctx: RequestContext, id: string): Promise<TimesheetDetailData> {
    await assertCanApproveTime(ctx, id);
    return runInPmContext(ctx, async (db) => {
        const row = await TimesheetRepository.getWithPerson(db, ctx, id);
        if (!row) timesheetNotFound();
        const weekStart = dateKeyOf(row.weekStart);
        const v = await visibleProjects(ctx, db);
        const entries = await TimeEntryRepository.listForPerson(db, ctx, row.userId, row.weekStart, dateOnlyValue(addDays(weekStart, 6)));
        if (entries.length > WEEK_ENTRIES_TAKE) {
            throw new AppError(`This week holds more than ${WEEK_ENTRIES_TAKE} entries.`, 'TIME_WEEK_TOO_LARGE', 422, true, { reason: 'TIME_WEEK_TOO_LARGE', limit: WEEK_ENTRIES_TAKE });
        }
        const itemIds = [...new Set(entries.flatMap((e) => e.workItemId ?? []))];
        const visible = itemIds.length > 0 ? await WorkItemRepository.findVisibleByIds(db, ctx, v, itemIds) : [];
        const items = new Map<string, TimeEntryItem>(visible.map((i) => [i.id, itemOf(i)]));
        const names = await PmMemberRepository.contactsOf(db, ctx, row.decidedByUserId ? [row.decidedByUserId] : []);
        const totals = new Map<string, number>();
        const sums = { minutes: 0, billableMinutes: 0, entries: 0 };
        for (const e of entries) {
            if (e.minutes === null) continue;
            const date = dateKeyOf(e.workDate);
            totals.set(date, (totals.get(date) ?? 0) + e.minutes);
            sums.minutes += e.minutes;
            if (e.billable) sums.billableMinutes += e.minutes;
            sums.entries += 1;
        }
        const decides = row.userId !== ctx.userId && mayDecideTime(ctx);
        return {
            timesheet: toTimesheetData(row, names),
            personName: row.user.name,
            entries: entries.map((e) => ({ ...toEntryData(e), item: itemFor(e.workItemId, items, v) })),
            dayTotals: weekDays(weekStart).map((date) => ({ date, minutes: totals.get(date) ?? 0 })),
            sums,
            viewer: {
                approve: decides && row.status === 'SUBMITTED',
                return: decides && row.status === 'SUBMITTED',
                reopen: decides && row.status === 'APPROVED',
            },
        };
    });
}
