/**
 * The schedule of the status reports (Islestone module 7.4c): when a period of a
 * definition has ended, its draft starts by itself and the person named to write it
 * hears that it waits. Run every quarter of an hour by `pm-status-report-draft`, while
 * the deployment opens it (`PM_STATUS_REPORT_SENDING`). It files nothing and sends
 * nothing: a person does.
 *
 * **When.** The next period (`lib/pm/status/report-period.ts`) is due once its last
 * day is over where the project works, by the project's own calendar. Its day begins
 * at six in the morning here, so nobody hears of a draft at midnight.
 *
 * **One draft at a time.** Nothing starts while an earlier draft of the definition is
 * not filed, so a report nobody writes does not pile up: once it is filed or thrown
 * away the next draft is on the last whole period, however many went by. A draft a
 * person throws away is not started again (`autoDraftedTo`). Under the definition's
 * lock everything is asked again, so a second worker, or a repeated run, finds nothing
 * due; the unique key on definition, period and revision holds the same rule beneath.
 *
 * **Whose rights.** The figures are read as the named writer, with the role they have
 * now: they file the report, so a blocker in a project they may not see must not be in
 * it. The draft itself, and its audit entry, are the workspace's system user's, since
 * nobody started it. So where nobody is named, or the person left or may no longer
 * write the project's reports, there are no rights to read it with and no draft starts:
 * a draft without its notice would be one nobody knows of. The definition's card says
 * which it is, and the next run after somebody is named starts it.
 *
 * **The door.** `draftStatusReport` stays a person's alone. This one asks
 * `assertScheduledDraft`, which admits a job with a writer's rights and nothing else,
 * and shares the draft's code with it (`startDraft`).
 */
import { resolveMemberContext } from '@/app-layer/context-system';
import { resolveProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertScheduledDraft, mayWriteStatusReports } from '@/app-layer/policies/pm/status-report';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { StatusReportRepository, type ScheduledDefinitionRow } from '@/app-layer/repositories/pm/StatusReportRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { dueReportPeriod } from '@/lib/pm/status/report-period';
import type { StatusReportPeriod } from '@/lib/pm/status/report-types';
import { isStatusReportSendingOpen } from '@/lib/pm/status/sending-switch';

import { tellStatusReport } from './bells';
import { startDraft } from './status-report';
import { projectsToday } from './status-report-definition';
import { dateOnly, parseDateOnly } from './work-item-shared';

/** The job, by the name its draft's audit entry carries. */
const JOB = 'pm-status-report-draft';
/** How far into the project's day its schedule begins it: a draft is announced from six in the morning. */
const DAY_BEGINS_AFTER_MS = 6 * 60 * 60 * 1000;
/** Definitions read at a time. */
const PAGE = 100;
/** The drafts one run starts in one workspace; the next run goes on with the rest. */
export const DRAFTS_PER_RUN = 100;

export type ScheduledDraftOutcome = 'STARTED' | 'NOT_DUE' | 'NO_WRITER';

export interface ScheduledDraftRun {
    /** The definitions a draft was due for. */
    due: number;
    started: number;
    /** Those whose writer may no longer write them. */
    withoutWriter: number;
    failed: number;
}

/** The period due for each of these definitions now; those with nothing due, or with a draft that waits, are left out. */
async function duePeriods(db: PrismaTx, ctx: RequestContext, rows: readonly ScheduledDefinitionRow[], now: Date): Promise<Map<string, StatusReportPeriod>> {
    const ids = rows.map((r) => r.id);
    const [waiting, lastDays] = [await StatusReportRepository.withOpenDraft(db, ctx, ids), await StatusReportRepository.lastDays(db, ctx, ids)];
    const todayOf = await projectsToday(db, ctx, rows.map((r) => r.project), new Date(now.getTime() - DAY_BEGINS_AFTER_MS));
    const due = new Map<string, StatusReportPeriod>();
    for (const r of rows) {
        if (waiting.has(r.id)) continue;
        const [reported, drafted] = [dateOnly(lastDays.get(r.id)), dateOnly(r.autoDraftedTo)];
        const lastTo = reported !== null && drafted !== null && drafted > reported ? drafted : (reported ?? drafted);
        const period = dueReportPeriod(r.frequency, todayOf(r.project), lastTo);
        if (period) due.set(r.id, period);
    }
    return due;
}

/** Start one definition's due draft for its writer, and tell them. */
async function startScheduledDraft(ctx: RequestContext, row: ScheduledDefinitionRow, period: StatusReportPeriod, now: Date): Promise<ScheduledDraftOutcome> {
    const writerId = row.ownerUserId!;
    const writer = await resolveMemberContext({ tenantId: ctx.tenantId, userId: writerId, job: JOB, discriminator: row.id });
    // A job with the writer's rights: no person, whatever the resolution leaves out.
    const readAs: RequestContext | null = writer && { ...writer, actorType: 'JOB' };
    const sees = readAs && resolveProjectVisibility(readAs);
    if (!readAs || !mayWriteStatusReports(readAs) || !(sees?.kind === 'ALL' || sees?.projectIds.includes(row.projectId))) return 'NO_WRITER';
    await assertScheduledDraft(readAs, row.id);

    const stillDue = async (db: PrismaTx) => {
        const again = await StatusReportRepository.scheduled(db, ctx, row.id);
        if (again?.ownerUserId !== writerId) return false;
        const due = (await duePeriods(db, ctx, [again], now)).get(row.id);
        if (due?.from !== period.from || due.to !== period.to) return false;
        // Their membership is read FOR KEY SHARE, so a removal in flight is waited for and seen.
        return (await PmMemberRepository.statusReportWritersAmong(db, ctx, row.projectId, [writerId], true)).has(writerId);
    };
    try {
        const started = await startDraft(
            { ctx, readAs, stillDue, said: { details: 'The schedule started a draft of a status report', metadata: { bySchedule: true, writerUserId: writerId } } },
            row.projectId,
            { definitionId: row.id, ...period },
            now,
            async (db, { id, project, definition }) => {
                await StatusReportRepository.setAutoDraftedTo(db, ctx, row.id, parseDateOnly(period.to)!);
                await tellStatusReport(db, ctx, { reportId: id, name: definition.name, project, period, what: 'DRAFTED' }, [writerId]);
                return id;
            },
        );
        return started === null ? 'NOT_DUE' : 'STARTED';
    } catch (err) {
        // Somebody drafted the period, or archived the definition or its project, since the page was read.
        if (err instanceof ConflictError) return 'NOT_DUE';
        throw err;
    }
}

/** One workspace's run: every definition whose period has ended. One that fails keeps no other waiting. */
export async function startDueStatusReportDrafts(ctx: RequestContext, now: Date = new Date()): Promise<ScheduledDraftRun> {
    const run: ScheduledDraftRun = { due: 0, started: 0, withoutWriter: 0, failed: 0 };
    if (!isStatusReportSendingOpen()) return run;
    let after: string | null = null;
    for (;;) {
        const from: string | null = after;
        // guardrail-allow: n+1 — one bounded page of definitions a pass, its reads batched.
        const { rows, due } = await runInPmReadContext(ctx, async (db) => {
            const page = await StatusReportRepository.scheduledPage(db, ctx, from, PAGE);
            return { rows: page, due: await duePeriods(db, ctx, page, now) };
        });
        for (const row of rows) {
            const period = due.get(row.id);
            if (!period) continue;
            if (run.started >= DRAFTS_PER_RUN) return run;
            run.due += 1;
            try {
                // guardrail-allow: n+1 — one draft a definition, at most DRAFTS_PER_RUN a run.
                const outcome = await startScheduledDraft(ctx, row, period, now);
                if (outcome === 'STARTED') run.started += 1;
                else if (outcome === 'NO_WRITER') run.withoutWriter += 1;
            } catch (err) {
                run.failed += 1;
                logger.warn('a status report draft did not start by itself; the next run tries again', { component: 'pm-status-reports', definitionId: row.id, err: err instanceof Error ? err : new Error(String(err)) });
            }
        }
        if (rows.length < PAGE) return run;
        after = rows.at(-1)!.id;
    }
}
