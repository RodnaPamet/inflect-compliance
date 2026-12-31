/**
 * What somebody has to do about an employment event, as tasks on the one
 * shared engine (Inflect Business P22.2, decision U23).
 *
 * A task's title carries the employment number and nothing else: no name, no
 * kind of event, no pay. It is assigned to the person who recorded the event
 * and seen by everybody who manages employment (owner decision 2026-12-22), so
 * a colleague carries on when that person is away. A restricted employment's
 * steps are seen only with the payroll key, as the employment is.
 *
 * That visibility is the database's (`task_audience`). Every write on an
 * employment settles all of its steps from what the records say, whoever made
 * it: an approver who accepts a record sees no step and still closes one.
 *
 * Nothing here starts anything outside ERP. A termination's access review is
 * a reminder to a person; no account is touched.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { isTerminalStatus } from '@/app-layer/domain/task-status';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import { addCalendarDays, isWorkingDay } from '@/lib/working-days';
import { dateAsDay } from '@/lib/erp/books';
import type { EmploymentEventKind } from '@/lib/erp/hr/deadlines';
import type { HrStepKind, HrStepView } from '@/lib/erp/hr/wire';
import { TASK_AUDIENCES, type TaskAudience } from '@/lib/modules/task-audiences';
import {
    changeModuleTaskInTx,
    createModuleTaskInTx,
    listModuleTasksInTx,
    moduleTaskFingerprint,
    moduleTasksChanged,
    setModuleTaskAudienceInTx,
    withModuleTaskAudienceInTx,
    type ModuleTaskRow,
} from '../../task-module';
import { erpStaleVersion, isErpRecordId } from '../policy';
import { eventDeadline } from './event-views';
import { assertNotOwnRecord, ownEmployeeIdsInTx } from './own';
import { assertErpHr, openEmploymentWhere } from './policy';
import { actorId, lockEmploymentInTx, memberNamesInTx } from './records';

const TITLES: Readonly<Record<HrStepKind, string>> = {
    REGISTER_RECORD: 'Employment register record for',
    EMPLOYEE_COPY: 'Employee copy for',
    LAST_TIME: 'Attendance check for',
    ACCESS_REVIEW: 'Access review for',
};

/** These two are done when the record says so, never by a click. */
const FOLLOW_THE_RECORD: readonly HrStepKind[] = ['REGISTER_RECORD', 'EMPLOYEE_COPY'];

/** An employment has a handful of events with at most three steps each. */
const STEPS_MAX = 200;

const stepKey = (eventId: string, step: HrStepKind) => `erp-hr:${eventId}:${step}`;

function stepOfKey(createKey: string | null): { eventId: string; step: HrStepKind } | null {
    const [prefix, eventId, step] = (createKey ?? '').split(':');
    return prefix === 'erp-hr' && eventId && step in TITLES ? { eventId, step: step as HrStepKind } : null;
}

/** The steps an event opens, with the day each is due. */
export function stepsForEvent(e: { eventKind: EmploymentEventKind; submitBy: string; effectiveOn: string }): Array<{ step: HrStepKind; dueOn: string }> {
    if (e.eventKind === 'AMENDMENT') return [{ step: 'REGISTER_RECORD', dueOn: e.submitBy }];
    if (e.eventKind === 'TERMINATION') {
        return [
            { step: 'REGISTER_RECORD', dueOn: e.submitBy },
            { step: 'LAST_TIME', dueOn: e.effectiveOn },
            { step: 'ACCESS_REVIEW', dueOn: e.effectiveOn },
        ];
    }
    // The start cannot wait for the statutory window: the record is due the working day before it.
    let before = addCalendarDays(e.effectiveOn, -1);
    while (!isWorkingDay(before)) before = addCalendarDays(before, -1);
    return [
        { step: 'REGISTER_RECORD', dueOn: before < e.submitBy ? before : e.submitBy },
        { step: 'EMPLOYEE_COPY', dueOn: e.effectiveOn },
    ];
}

/** Who reads an employment's steps. */
const audienceOf = (employment: { restrictedAt: Date | null }): TaskAudience => (employment.restrictedAt ? 'ERP_HR_RESTRICTED' : 'ERP_HR');

/** Open an event's steps, assigned to the person recording it. Repeating it opens nothing new. */
export async function openStepsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    event: { id: string; eventKind: EmploymentEventKind; submitBy: string; effectiveOn: string },
    employment: { id: string; employmentNumber: string; timeZone: string; restrictedAt: Date | null },
): Promise<void> {
    const me = actorId(ctx);
    for (const { step, dueOn } of stepsForEvent(event)) {
        await createModuleTaskInTx(
            db,
            ctx,
            'ERP',
            {
                title: `${TITLES[step]} ${employment.employmentNumber}`,
                assigneeUserId: me,
                visibleToAudience: audienceOf(employment),
                deadline: { kind: 'DATE', on: dueOn, timeZone: employment.timeZone },
                links: [{ entityType: 'EMPLOYMENT', entityId: employment.id }],
                createKey: stepKey(event.id, step),
                createFingerprint: moduleTaskFingerprint([event.id, step]),
                auditEvent: 'erp_hr_step_opened',
            },
            'ERP_HR_COMMAND_REUSED',
        );
    }
}

async function stepTasksInTx(db: PrismaTx, ctx: RequestContext, employmentId: string) {
    const rows = await listModuleTasksInTx(db, ctx, 'ERP', { about: { entityType: 'EMPLOYMENT', entityId: employmentId } }, { take: STEPS_MAX });
    return rows.flatMap((task) => {
        const of = stepOfKey(task.createKey);
        return of ? [{ task, ...of }] : [];
    });
}

/** A restricted employment's steps are read only with the payroll key, from the write that restricts it. */
export async function restrictStepsInTx(db: PrismaTx, ctx: RequestContext, employmentId: string): Promise<void> {
    await setModuleTaskAudienceInTx(db, ctx, 'ERP', { entityType: 'EMPLOYMENT', entityId: employmentId }, 'ERP_HR_RESTRICTED');
}

/**
 * Bring an employment's steps in line with the records, whoever is acting:
 * closed when the record is registered or the copy handed over, cancelled with
 * their event, and due again three days from a refusal.
 */
export async function settleStepsInTx(db: PrismaTx, ctx: RequestContext, employment: { id: string; timeZone: string }): Promise<void> {
    await withModuleTaskAudienceInTx(db, ctx, TASK_AUDIENCES, () => settleInTx(db, ctx, employment));
}

async function settleInTx(db: PrismaTx, ctx: RequestContext, employment: { id: string; timeZone: string }): Promise<void> {
    const open = (await stepTasksInTx(db, ctx, employment.id)).filter((s) => !isTerminalStatus(s.task.status));
    if (open.length === 0) return;
    const ids = [...new Set(open.map((s) => s.eventId))];
    const events = await db.erpEmploymentEvent.findMany({
        where: { tenantId: ctx.tenantId, employmentId: employment.id, id: { in: ids } },
        select: {
            id: true, eventKind: true, status: true, submitBy: true, correctBy: true, escalationReference: true,
            submissions: { select: { id: true, attempt: true, status: true, remediateBy: true, employeeCopyOn: true } },
        },
        take: ids.length,
    });
    const byId = new Map(events.map((e) => [e.id, e]));
    const now = new Date();
    for (const { task, eventId, step } of open) {
        const e = byId.get(eventId);
        if (!e) continue;
        const done =
            (step === 'REGISTER_RECORD' && e.status === 'REGISTERED') ||
            (step === 'EMPLOYEE_COPY' && e.submissions.some((s) => s.status === 'ACCEPTED' && s.employeeCopyOn !== null));
        if (e.status === 'CANCELLED' || done) {
            const change = done ? { status: 'CLOSED' as const, completedAt: now } : { status: 'CANCELED' as const };
            await changeStepInTx(db, ctx, task, change);
            continue;
        }
        const due = step === 'REGISTER_RECORD' && e.submissions.some((s) => s.status === 'REJECTED') ? eventDeadline({ ...e, submitBy: dateAsDay(e.submitBy) }) : null;
        if (due !== null && (!task.dueOn || dateAsDay(task.dueOn) !== due)) {
            await changeStepInTx(db, ctx, task, { deadline: { kind: 'DATE', on: due, timeZone: employment.timeZone } });
        }
    }
}

async function changeStepInTx(db: PrismaTx, ctx: RequestContext, task: ModuleTaskRow, change: Parameters<typeof changeModuleTaskInTx>[5]): Promise<ModuleTaskRow> {
    const after = await changeModuleTaskInTx(db, ctx, 'ERP', task.id, task.version, change);
    if (!after) throw erpStaleVersion('step', { id: task.id });
    const verb = change.status === 'CLOSED' ? 'completed' : change.status === 'CANCELED' ? 'cancelled' : 'rescheduled';
    await logEvent(db, ctx, {
        action: `ERP_HR_STEP_${verb.toUpperCase()}`,
        entityType: 'Task',
        entityId: task.id,
        detailsJson: { category: 'custom', event: `erp_hr_step_${verb}`, step: stepOfKey(task.createKey)?.step },
    });
    return after;
}

function stepView(ctx: RequestContext, task: ModuleTaskRow, of: { eventId: string; step: HrStepKind }, names: Map<string, string>, own: boolean): HrStepView {
    const open = !isTerminalStatus(task.status);
    return {
        taskId: task.id,
        step: of.step,
        eventId: of.eventId,
        title: task.title,
        dueOn: task.dueOn ? dateAsDay(task.dueOn) : null,
        assigneeName: task.assigneeUserId ? (names.get(task.assigneeUserId) ?? null) : null,
        done: !open,
        canComplete: open && !own && !FOLLOW_THE_RECORD.includes(of.step) && ctx.appPermissions?.erp_hr?.manage === true,
    };
}

async function readEmploymentInTx(db: PrismaTx, ctx: RequestContext, employmentId: string) {
    const e = isErpRecordId(employmentId)
        ? await db.erpEmployment.findFirst({ where: { id: employmentId, tenantId: ctx.tenantId, ...openEmploymentWhere(ctx) }, select: { id: true, employeeId: true, timeZone: true } })
        : null;
    if (!e) throw notFound('Employment not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return e;
}

/** An employment's steps, soonest first, for somebody who manages employment; anybody else is answered none. */
export async function listHrSteps(ctx: RequestContext, employmentId: string): Promise<HrStepView[]> {
    await assertErpHr(ctx, 'view', 'ErpEmployment', employmentId);
    return runInTenantReadContext(ctx, async (db) => {
        const e = await readEmploymentInTx(db, ctx, employmentId);
        const steps = await stepTasksInTx(db, ctx, e.id);
        const names = await memberNamesInTx(db, ctx.tenantId, steps.map((s) => s.task.assigneeUserId));
        const own = (await ownEmployeeIdsInTx(db, ctx)).has(e.employeeId);
        return steps.map((s) => stepView(ctx, s.task, s, names, own));
    });
}

/** Tick off an attendance check or an access review. Doing it again changes nothing. */
export async function completeHrStep(ctx: RequestContext, employmentId: string, taskId: string): Promise<HrStepView> {
    await assertErpHr(ctx, 'manage', 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const view = await runInTenantContext(ctx, async (db) => {
        const e = await readEmploymentInTx(db, ctx, employmentId);
        await lockEmploymentInTx(db, ctx.tenantId, e.id);
        await settleStepsInTx(db, ctx, e);
        const found = (await stepTasksInTx(db, ctx, e.id)).find((s) => s.task.id === taskId);
        if (!found) throw notFound('Step not found.', { reason: 'ERP_HR_NOT_FOUND' });
        let task = found.task;
        if (!isTerminalStatus(task.status)) {
            if (FOLLOW_THE_RECORD.includes(found.step)) {
                throw new ConflictError('This step is done when its register record is.', { reason: 'ERP_HR_STEP_FOLLOWS_RECORD' });
            }
            task = await changeStepInTx(db, ctx, task, { status: 'CLOSED', completedAt: new Date() });
        }
        return stepView(ctx, task, found, await memberNamesInTx(db, ctx.tenantId, [task.assigneeUserId]), false);
    });
    await moduleTasksChanged(ctx);
    return view;
}
