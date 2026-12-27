/**
 * A project's status reports (Islestone module 7.4b; its roadmap 7.4): a draft on
 * one period of a definition, filed by a person, then read-only.
 *
 * - **A draft** is the definition's sections with the figures of the project's
 *   Status page over the period (`getProjectStatusFacts`, 7.4a), copied, and room
 *   for a person's text in each. There is one report per definition and period:
 *   a second draft is a 409 that names the first.
 * - **The figures are a copy.** They change only when somebody reads them again
 *   (`refreshStatusReportFigures`), never by themselves, and the report says when
 *   they were read. A draft is filed with figures read the same day (409
 *   `REPORT_FIGURES_OLD`), so what is filed is what the project said then and what
 *   the person who files it saw. Who is over capacity is not among them: 7.4a keeps
 *   it apart (`StatusNotForReports`) and nothing here reads it.
 * - **A project its readers do not see is never named** (8.4b). An item outside the
 *   report's project may block one of its own, or have left it. A draft names only
 *   those of projects everybody sees ({@link factsToStore}), and a report is read with
 *   its reader's own sight ({@link factsSeenBy}), because a project may be closed after
 *   the report was filed. The stored report and its hash never change.
 * - **Filing** stamps who and when with a hash of the whole report. From then on the
 *   database refuses every change of it (the trigger `status_report_frozen`).
 * - **A correction** is the same report's next revision: a new draft with the filed
 *   one's texts and its figures as they were filed, which may be read again. Filed, it
 *   replaces the one before, which stays readable and says so.
 * - **Sending** (7.4c): filing a report, a correction too, owes its sending to the
 *   definition's recipient list in the same transaction, while the deployment sends
 *   reports; the job sends it (`./status-report-send.ts`). A draft's page says how many
 *   people filing it would tell, to whoever may file it.
 * - **The schedule** (7.4c) starts a draft with the code a person's draft starts with
 *   ({@link startDraft}), through a door of its own (`./status-report-schedule.ts`).
 *   Nothing is ever filed but by a person.
 * - **A text a model drafted** (7.4d, `./status-report-text.ts`) is saved like any other,
 *   with a mark that says so. Filing, saving over it and discarding tell the Platform's
 *   decision log what became of it (`./status-report-answers.ts`).
 *
 * Reading asks what the Status page asks, writing also `pm_projects.edit`, and only
 * a signed-in person does either (`policies/pm/status-report.ts`). The project's
 * visibility is the report's: one of a project the caller does not see is a 404. An
 * archived project's reports are read-only.
 *
 * Every write is audited by ids, dates and counts, never by what a report says. No
 * search index, knowledge source, agent or assistant reads a report; the figures of one
 * draft reach a model when its writer asks for a text (7.4d), and nothing else of it does.
 */
import { logEvent } from '@/app-layer/events/audit';
import { answersIn, draftedSections, emptyContent, itemsNamedIn, orderedSections, parseReportFacts, reportFactsOf, reportHash, sectionsOf, withItemsUnnamed, withTexts } from '@/app-layer/domain/pm/status/report-content';
import { openProjects, visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadStatusReports, assertCanWriteStatusReports, mayWriteStatusReports } from '@/app-layer/policies/pm/status-report';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { StatusReportRepository, type StatusReportCursor, type StatusReportHeaderRow, type StatusReportPlace, type StatusReportRow } from '@/app-layer/repositories/pm/StatusReportRepository';
import type { DraftStatusReportInput, StatusReportTextsInput } from '@/app-layer/schemas/pm/status-report.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { deferAfterCommit } from '@/lib/pm/live/collector';
import {
    STATUS_REPORT_TEXT_MAX,
    STATUS_REPORTS_PAGE,
    type StatusReportData,
    type StatusReportFacts,
    type StatusReportListRow,
    type StatusReportPage,
    type StatusReportRevisionRef,
    type StatusReportSectionKey,
    type StatusReportState,
    type StatusReportWillSend,
} from '@/lib/pm/status/report-types';
import { isStatusReportSendingOpen } from '@/lib/pm/status/sending-switch';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { tenantSystemUserId } from '@/lib/tenant-system-user';

import { getProjectStatusFacts } from './project-status';
import { marksGiven, tellOutcomes } from './status-report-answers';
import { listRefOf, loadDefinition, loadReportProject, projectToday, versionConflict } from './status-report-definition';
import { queueStatusReportSend, sentOf, statusReportPeople } from './status-report-send';
import { assertProjectWritable, dateOnly, itemsOutOfSight, parseDateOnly, preconditionRequired } from './work-item-shared';

type Project = Awaited<ReturnType<typeof loadReportProject>>;
type Definition = Awaited<ReturnType<typeof loadDefinition>>;

const periodOf = (r: Pick<StatusReportHeaderRow, 'periodFrom' | 'periodTo'>) => ({ from: dateOnly(r.periodFrom)!, to: dateOnly(r.periodTo)! });
const following = (r: StatusReportPlace): StatusReportPlace => ({ definitionId: r.definitionId, periodFrom: r.periodFrom, periodTo: r.periodTo, revision: r.revision + 1 });
const placeKey = (r: StatusReportPlace) => `${r.definitionId}|${dateOnly(r.periodFrom)}|${dateOnly(r.periodTo)}|${r.revision}`;
const stateOf = (r: StatusReportHeaderRow, next: StatusReportHeaderRow | undefined): StatusReportState => (r.filedAt === null ? 'DRAFT' : next?.filedAt ? 'REPLACED' : 'FILED');
const refOf = (r: StatusReportHeaderRow | undefined): StatusReportRevisionRef | null => (r ? { id: r.id, revision: r.revision, filed: r.filedAt !== null } : null);

/** A correction that still holds the filed report's figures: they are the same figures, however old. */
const carriesFiguresOf = (r: StatusReportHeaderRow, corrected: StatusReportHeaderRow | undefined) => corrected?.factsReadAt.getTime() === r.factsReadAt.getTime();

// ─── What it may name ─────────────────────────────────────────────────────

/** A report's figures with the items of every project outside `v` counted and not named. */
async function factsSeenBy(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, facts: StatusReportFacts): Promise<StatusReportFacts> {
    return withItemsUnnamed(facts, await itemsOutOfSight(db, ctx, v, itemsNamedIn(facts)));
}

/** The figures a draft keeps: what everybody who sees the report's project may be told, whoever reads them. */
async function factsToStore(db: PrismaTx, ctx: RequestContext, projectId: string, facts: StatusReportFacts): Promise<string> {
    const open = await openProjects(db, ctx.tenantId);
    const readers: ProjectVisibility = open.kind === 'ALL' ? open : { kind: 'GRANTED', projectIds: [...open.projectIds, projectId] };
    return JSON.stringify(await factsSeenBy(db, ctx, readers, facts));
}

// ─── Reads ────────────────────────────────────────────────────────────────

/**
 * One report of a project the caller sees, in the caller's transaction and behind its
 * gate; else a 404. A guest (8.4f) is shown what was filed: a draft is the
 * workspace's own work, and to them it is not there.
 */
async function loadReport(db: PrismaTx, ctx: RequestContext, id: string): Promise<{ row: StatusReportRow; project: Project }> {
    const row = await StatusReportRepository.report(db, ctx, id);
    if (!row || (ctx.projectGuest && row.filedAt === null)) throw notFound('Status report not found');
    return { row, project: await loadReportProject(db, ctx, row.projectId) };
}

/** The report one revision before this one, and the one after, where they exist. */
async function neighboursOf(db: PrismaTx, ctx: RequestContext, row: StatusReportRow) {
    const found = await StatusReportRepository.at(db, ctx, [{ ...row, revision: row.revision - 1 }, following(row)]);
    return { corrected: found.find((r) => r.revision < row.revision), next: found.find((r) => r.revision > row.revision) };
}

/** The schedule drafts as the workspace's system user, which is nobody (7.4c). */
const startedByItself = (ctx: RequestContext, r: Pick<StatusReportHeaderRow, 'createdByUserId'>) => r.createdByUserId === tenantSystemUserId(ctx.tenantId);

/** What filing this draft would send, asked for whoever may file it: counts alone, since a reader may not know a list's people. */
async function willSendOf(db: PrismaTx, ctx: RequestContext, row: StatusReportHeaderRow, project: Project): Promise<StatusReportWillSend | null> {
    if (row.filedAt !== null || project.archivedAt !== null || !mayWriteStatusReports(ctx)) return null;
    const list = listRefOf(await loadDefinition(db, ctx, row.projectId, row.definitionId));
    if (!list) return null;
    const sending = isStatusReportSendingOpen();
    const { people, leftOut } = await statusReportPeople(db, ctx, row.projectId, list.id);
    return { list, people: sending ? people.length : 0, leftOut, sending };
}

/** One report as its page shows it, in the caller's transaction and behind its gate. */
export async function readStatusReportInTx(db: PrismaTx, ctx: RequestContext, id: string, now: Date): Promise<StatusReportData> {
    const { row, project } = await loadReport(db, ctx, id);
    const { corrected, next } = await neighboursOf(db, ctx, row);
    const { today } = await projectToday(db, ctx, project, now);
    const facts = await factsSeenBy(db, ctx, await visibleProjects(ctx, db), parseReportFacts(row.factsJson));
    const people = await PmMemberRepository.partiesOf(db, ctx, [row.createdByUserId, ...(row.filedByUserId ? [row.filedByUserId] : [])]);
    return {
        id: row.id,
        projectId: row.projectId,
        projectKey: project.keyPrefix,
        projectArchived: project.archivedAt !== null,
        definitionId: row.definitionId,
        name: row.name,
        period: periodOf(row),
        revision: row.revision,
        state: stateOf(row, next),
        sections: sectionsOf(row.contentJson, row.factsReadAt.toISOString()),
        facts,
        factsReadAt: row.factsReadAt.toISOString(),
        figuresOutOfDate: row.filedAt === null && facts.period.asOf !== today && !carriesFiguresOf(row, corrected),
        version: row.version,
        createdBy: people.get(row.createdByUserId)?.name ?? null,
        startedByItself: startedByItself(ctx, row),
        createdAt: row.createdAt.toISOString(),
        filedBy: row.filedByUserId ? people.get(row.filedByUserId)?.name ?? null : null,
        filedAt: row.filedAt?.toISOString() ?? null,
        contentHash: row.contentHash,
        corrects: refOf(corrected),
        correction: ctx.projectGuest && next?.filedAt === null ? null : refOf(next),
        willSend: await willSendOf(db, ctx, row, project),
        // To whom it went is not a guest's to know.
        sent: row.filedAt && !ctx.projectGuest ? sentOf(await StatusReportRepository.sendOf(db, ctx, row.id), now) : null,
    };
}

export async function getStatusReport(ctx: RequestContext, id: string, now: Date = new Date()): Promise<StatusReportData> {
    await assertCanReadStatusReports(ctx, id);
    return runInPmReadContext(ctx, (db) => readStatusReportInTx(db, ctx, id, now));
}

/** One draft as its writer read it: in a project that is not archived, not filed, of that version. */
export async function getStatusReportDraft(ctx: RequestContext, id: string, expectedVersion: number | undefined, now: Date = new Date()): Promise<StatusReportData> {
    await assertCanWriteStatusReports(ctx, id);
    if (expectedVersion === undefined) throw preconditionRequired();
    return runInPmReadContext(ctx, async (db) => {
        await loadDraft(db, ctx, id, expectedVersion);
        return readStatusReportInTx(db, ctx, id, now);
    });
}

function decodeCursor(raw: string | undefined): StatusReportCursor | undefined {
    if (!raw) return undefined;
    const [at, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
    const createdAt = new Date(at ?? '');
    if (!id || Number.isNaN(createdAt.getTime())) throw badRequest('The cursor is not valid.', { reason: 'CURSOR_INVALID' });
    return { createdAt, id };
}

/** A project's reports, drafts among them but for a guest, the last drafted first. */
export async function listStatusReports(ctx: RequestContext, projectId: string, query: { cursor?: string; limit?: number } = {}): Promise<StatusReportPage> {
    await assertCanReadStatusReports(ctx);
    const take = query.limit ?? STATUS_REPORTS_PAGE;
    return runInPmReadContext(ctx, async (db) => {
        const project = await loadReportProject(db, ctx, projectId);
        const rows = await StatusReportRepository.page(db, ctx, project.id, decodeCursor(query.cursor), take + 1, { filedOnly: ctx.projectGuest !== undefined });
        const page = rows.slice(0, take);
        const after = new Map((await StatusReportRepository.at(db, ctx, page.map(following))).map((r) => [placeKey(r), r]));
        const people = await PmMemberRepository.partiesOf(db, ctx, page.map((r) => r.filedByUserId ?? r.createdByUserId));
        const last = page.at(-1);
        return {
            reports: page.map(
                (r): StatusReportListRow => ({
                    id: r.id,
                    definitionId: r.definitionId,
                    name: r.name,
                    period: periodOf(r),
                    revision: r.revision,
                    state: stateOf(r, after.get(placeKey(following(r)))),
                    createdAt: r.createdAt.toISOString(),
                    filedAt: r.filedAt?.toISOString() ?? null,
                    by: people.get(r.filedByUserId ?? r.createdByUserId)?.name ?? null,
                    startedByItself: r.filedAt === null && startedByItself(ctx, r),
                }),
            ),
            timeZone: (await projectToday(db, ctx, project, new Date())).timeZone,
            nextCursor: rows.length > take && last ? Buffer.from(`${last.createdAt.toISOString()}|${last.id}`, 'utf8').toString('base64url') : null,
        };
    });
}

// ─── Drafts ───────────────────────────────────────────────────────────────

/** Everything that refuses a new draft: an archived project or definition, a period that has not begun, a report already on it. */
async function assertMayDraft(db: PrismaTx, ctx: RequestContext, projectId: string, input: DraftStatusReportInput, now: Date) {
    const project = await loadReportProject(db, ctx, projectId);
    assertProjectWritable(project);
    const definition = await loadDefinition(db, ctx, project.id, input.definitionId);
    if (definition.archivedAt) throw new ConflictError('The status report is archived; restore it to draft one.', { reason: 'STATUS_REPORT_ARCHIVED' });
    if (input.to < input.from) throw badRequest('The period ends before it starts.', { reason: 'REPORT_PERIOD_ORDER' });
    if (input.from > (await projectToday(db, ctx, project, now)).today) throw badRequest('A status report cannot be on a period that has not started.', { reason: 'REPORT_PERIOD_AHEAD' });
    const taken = await StatusReportRepository.newestOn(db, ctx, definition.id, parseDateOnly(input.from)!, parseDateOnly(input.to)!);
    if (taken?.filedAt) throw new ConflictError('This period already has a filed report. Correct that one instead.', { reason: 'REPORT_PERIOD_FILED', reportId: taken.id });
    if (taken) throw new ConflictError('This period already has a draft.', { reason: 'REPORT_DRAFT_OPEN', reportId: taken.id });
    return { project, definition };
}

/** Who starts a draft and whose rights its figures are read with: one person, but for the schedule's draft (7.4c). */
interface DraftStart {
    /** The draft and its audit entry name this one. */
    ctx: RequestContext;
    /** The figures say what this one may see. */
    readAs: RequestContext;
    /** Asked again under the definition's lock, before anything is written; false starts nothing. */
    stillDue?: (db: PrismaTx) => Promise<boolean>;
    said: { details: string; metadata?: Record<string, unknown> };
}

/**
 * Start a report on a period: the definition's sections, and the figures as the
 * project stands. The gate is the caller's: a person's ({@link draftStatusReport})
 * or the schedule's (`./status-report-schedule.ts`). `finish` runs in the draft's own
 * transaction. Null when `stillDue` said no.
 */
export async function startDraft<T>(
    start: DraftStart,
    projectId: string,
    input: DraftStatusReportInput,
    now: Date,
    finish: (db: PrismaTx, draft: { id: string; project: Project; definition: Definition }) => Promise<T>,
): Promise<T | null> {
    const { ctx, readAs, stillDue, said } = start;
    // Asked before the figures are read, which takes its own transactions, and again under the definition's lock.
    await runInPmReadContext(readAs, (db) => assertMayDraft(db, readAs, projectId, input, now));
    const status = await getProjectStatusFacts(readAs, projectId, { from: input.from, to: input.to }, now);
    return runInPmContext(ctx, async (db) => {
        await StatusReportRepository.lockDefinition(db, ctx, input.definitionId);
        if (stillDue && !(await stillDue(db))) return null;
        const { project, definition } = await assertMayDraft(db, ctx, projectId, input, now);
        const sections = orderedSections(definition.sections);
        const { id } = await StatusReportRepository.createReport(db, ctx, {
            projectId: project.id,
            definitionId: definition.id,
            name: definition.name,
            periodFrom: parseDateOnly(input.from)!,
            periodTo: parseDateOnly(input.to)!,
            revision: 1,
            contentJson: emptyContent(sections),
            factsJson: await factsToStore(db, ctx, project.id, reportFactsOf(status, sections)),
            factsReadAt: now,
            createdByUserId: ctx.userId,
        });
        await logEvent(db, ctx, {
            action: 'STATUS_REPORT_DRAFTED',
            entityType: 'StatusReport',
            entityId: id,
            details: `${said.details} in project ${project.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'StatusReport', operation: 'created', summary: 'STATUS_REPORT_DRAFTED' },
            metadata: { projectId: project.id, definitionId: definition.id, from: input.from, to: input.to, ...said.metadata },
        });
        return finish(db, { id, project, definition });
    });
}

/** A person starts a draft: their own rights, their own name. */
export async function draftStatusReport(ctx: RequestContext, projectId: string, input: DraftStatusReportInput, now: Date = new Date()): Promise<StatusReportData> {
    await assertCanWriteStatusReports(ctx);
    const draft = await startDraft({ ctx, readAs: ctx, said: { details: 'Started a draft of a status report' } }, projectId, input, now, (db, { id }) => readStatusReportInTx(db, ctx, id, now));
    return draft!;
}

/** One change of a draft: its row held, a draft still, of the version the caller read. Answers it as it is after. */
async function changeDraft(
    ctx: RequestContext,
    id: string,
    expectedVersion: number | undefined,
    now: Date,
    change: (db: PrismaTx, row: StatusReportRow, project: Project) => Promise<{ action: string; details: string; changedFields: string[]; metadata?: Record<string, unknown> } | null>,
): Promise<StatusReportData> {
    if (expectedVersion === undefined) throw preconditionRequired();
    return runInPmContext(ctx, async (db) => {
        await StatusReportRepository.lockReport(db, ctx, id);
        const { row, project } = await loadDraft(db, ctx, id, expectedVersion);
        const done = await change(db, row, project);
        if (done) {
            await logEvent(db, ctx, {
                action: done.action,
                entityType: 'StatusReport',
                entityId: id,
                details: `${done.details} in project ${project.keyPrefix}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'StatusReport', operation: 'updated', changedFields: done.changedFields, summary: done.action },
                metadata: { projectId: project.id, definitionId: row.definitionId, ...periodOf(row), revision: row.revision, ...done.metadata },
            });
        }
        return readStatusReportInTx(db, ctx, id, now);
    });
}

/** A report that may be changed as the caller read it: a draft, of that version, in a project that is not archived. */
async function loadDraft(db: PrismaTx, ctx: RequestContext, id: string, expectedVersion: number): Promise<{ row: StatusReportRow; project: Project }> {
    const found = await loadReport(db, ctx, id);
    assertProjectWritable(found.project);
    if (found.row.filedAt) throw new ConflictError('This report is filed and cannot be changed. Correct it instead.', { reason: 'REPORT_FILED' });
    if (found.row.version !== expectedVersion) throw versionConflict(found.row.version);
    return found;
}

function cleanText(raw: string | null): string | null {
    const text = sanitizePlainText(raw ?? '').trim();
    if (text.length > STATUS_REPORT_TEXT_MAX) throw badRequest(`A section's text is at most ${STATUS_REPORT_TEXT_MAX} characters.`, { reason: 'REPORT_TEXT_TOO_LONG', max: STATUS_REPORT_TEXT_MAX });
    return text || null;
}

/** Which of a report's sections hold a text that a model drafted, for the audit; nothing where none does. */
function draftedMetadata(contentJson: string): { draftedByModel?: StatusReportSectionKey[] } {
    const keys = draftedSections(sectionsOf(contentJson));
    return keys.length > 0 ? { draftedByModel: keys } : {};
}

/** Save what a person wrote in the sections they send, and which of it a model drafted; the rest keep theirs. */
export async function saveStatusReportTexts(ctx: RequestContext, id: string, input: StatusReportTextsInput, expectedVersion: number | undefined, now: Date = new Date()): Promise<StatusReportData> {
    await assertCanWriteStatusReports(ctx, id);
    const texts = new Map(input.sections.map(({ key, text }) => [key, cleanText(text)]));
    const marks = await marksGiven(ctx, id, input.sections);
    let gone: string[] = [];
    const saved = await changeDraft(ctx, id, expectedVersion, now, async (db, row) => {
        const contentJson = withTexts(row.contentJson, texts, { marks, figuresReadAt: row.factsReadAt.toISOString() });
        if (contentJson === null) throw badRequest('This report does not have that section.', { reason: 'REPORT_SECTION_UNKNOWN' });
        if (contentJson === row.contentJson) return null;
        await StatusReportRepository.updateDraft(db, ctx, id, { contentJson });
        const left = answersIn(contentJson);
        gone = [...answersIn(row.contentJson).keys()].filter((answer) => !left.has(answer));
        return { action: 'STATUS_REPORT_DRAFT_UPDATED', details: 'Changed the text of a status report draft', changedFields: ['sections'], metadata: { sections: [...texts.keys()], ...draftedMetadata(contentJson) } };
    });
    await tellOutcomes(ctx, gone.map((answer) => [answer, 'REJECTED']));
    return saved;
}

/** Read a draft's figures again, as the project stands now. What people wrote stays. */
export async function refreshStatusReportFigures(ctx: RequestContext, id: string, expectedVersion: number | undefined, now: Date = new Date()): Promise<StatusReportData> {
    await assertCanWriteStatusReports(ctx, id);
    if (expectedVersion === undefined) throw preconditionRequired();
    // Refused before the figures are read, which takes its own transactions, and again under the row's lock.
    const { row } = await runInPmReadContext(ctx, (db) => loadDraft(db, ctx, id, expectedVersion));
    const status = await getProjectStatusFacts(ctx, row.projectId, periodOf(row), now);
    return changeDraft(ctx, id, expectedVersion, now, async (db, draft) => {
        const sections = sectionsOf(draft.contentJson).map((s) => s.key);
        await StatusReportRepository.updateDraft(db, ctx, id, { factsJson: await factsToStore(db, ctx, draft.projectId, reportFactsOf(status, sections)), factsReadAt: now });
        return { action: 'STATUS_REPORT_FIGURES_UPDATED', details: 'Read the figures of a status report draft again', changedFields: ['facts'] };
    });
}

/** Whether a draft's figures may be filed: read today, or a filed report's own. */
function assertFiguresCurrent(facts: StatusReportFacts, today: string, carried: boolean): void {
    if (carried || facts.period.asOf === today) return;
    throw new ConflictError('The figures were read on an earlier day. Update them before you file the report.', { reason: 'REPORT_FIGURES_OLD' });
}

/**
 * Owe a report being filed to the list its definition names now, and ask for it to be
 * sent once the filing has committed (7.4c). Nothing is owed while the deployment sends
 * no reports or no list is named, so nothing is sent later either.
 */
async function oweSending(db: PrismaTx, ctx: RequestContext, row: StatusReportRow, filedAt: Date): Promise<string | null> {
    if (!isStatusReportSendingOpen()) return null;
    const { recipientListId } = await loadDefinition(db, ctx, row.projectId, row.definitionId);
    if (!recipientListId) return null;
    await StatusReportRepository.oweSend(db, ctx, { reportId: row.id, filedAt }, recipientListId);
    deferAfterCommit(db, ctx.tenantId, () => queueStatusReportSend(ctx.tenantId, row.id));
    return recipientListId;
}

/** File a draft: who, when and the hash of what it says, together and once. */
export async function fileStatusReport(ctx: RequestContext, id: string, expectedVersion: number | undefined, now: Date = new Date()): Promise<StatusReportData> {
    await assertCanWriteStatusReports(ctx, id);
    let answers: ReturnType<typeof answersIn> = new Map();
    const filed = await changeDraft(ctx, id, expectedVersion, now, async (db, row, project) => {
        const { corrected } = await neighboursOf(db, ctx, row);
        assertFiguresCurrent(parseReportFacts(row.factsJson), (await projectToday(db, ctx, project, now)).today, carriesFiguresOf(row, corrected));
        const contentHash = reportHash({ ...row, ...periodOf(row), factsReadAt: row.factsReadAt.toISOString(), filedByUserId: ctx.userId, filedAt: now.toISOString() });
        await StatusReportRepository.updateDraft(db, ctx, id, { filedAt: now, filedByUserId: ctx.userId, contentHash });
        const recipientListId = await oweSending(db, ctx, row, now);
        answers = answersIn(row.contentJson);
        return {
            action: 'STATUS_REPORT_FILED',
            details: corrected ? 'Filed a corrected status report' : 'Filed a status report',
            changedFields: ['filedAt'],
            metadata: { contentHash, ...(corrected ? { replacesReportId: corrected.id } : {}), ...(recipientListId ? { recipientListId } : {}), ...draftedMetadata(row.contentJson) },
        };
    });
    await tellOutcomes(ctx, answers);
    return filed;
}

/** Throw a draft away. A filed report is never deleted. */
export async function discardStatusReportDraft(ctx: RequestContext, id: string, expectedVersion: number | undefined): Promise<void> {
    await assertCanWriteStatusReports(ctx, id);
    if (expectedVersion === undefined) throw preconditionRequired();
    const answers = await runInPmContext(ctx, async (db) => {
        await StatusReportRepository.lockReport(db, ctx, id);
        const { row, project } = await loadDraft(db, ctx, id, expectedVersion);
        await StatusReportRepository.deleteDraft(db, ctx, id);
        await logEvent(db, ctx, {
            action: 'STATUS_REPORT_DRAFT_DISCARDED',
            entityType: 'StatusReport',
            entityId: id,
            details: `Discarded a status report draft in project ${project.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'StatusReport', operation: 'deleted', summary: 'STATUS_REPORT_DRAFT_DISCARDED' },
            metadata: { projectId: project.id, definitionId: row.definitionId, ...periodOf(row), revision: row.revision },
        });
        return [...answersIn(row.contentJson).keys()];
    });
    await tellOutcomes(ctx, answers.map((answer) => [answer, 'REJECTED']));
}

/** Start the correction of a filed report: its next revision, with its texts and its figures as they were filed. */
export async function correctStatusReport(ctx: RequestContext, id: string, now: Date = new Date()): Promise<StatusReportData> {
    await assertCanWriteStatusReports(ctx, id);
    return runInPmContext(ctx, async (db) => {
        // Two people correcting one report meet here: the second finds the first one's draft.
        await StatusReportRepository.lockReport(db, ctx, id);
        const { row, project } = await loadReport(db, ctx, id);
        assertProjectWritable(project);
        if (!row.filedAt) throw new ConflictError('This report is still a draft. Change it directly.', { reason: 'REPORT_NOT_FILED' });
        const { next } = await neighboursOf(db, ctx, row);
        if (next?.filedAt) throw new ConflictError('This report was already replaced. Correct the newest one instead.', { reason: 'REPORT_REPLACED', reportId: next.id });
        if (next) throw new ConflictError('A correction of this report is already being written.', { reason: 'REPORT_DRAFT_OPEN', reportId: next.id });
        const draft = await StatusReportRepository.createReport(db, ctx, {
            projectId: row.projectId,
            definitionId: row.definitionId,
            name: row.name,
            periodFrom: row.periodFrom,
            periodTo: row.periodTo,
            revision: row.revision + 1,
            contentJson: row.contentJson,
            factsJson: row.factsJson,
            factsReadAt: row.factsReadAt,
            createdByUserId: ctx.userId,
        });
        await logEvent(db, ctx, {
            action: 'STATUS_REPORT_DRAFTED',
            entityType: 'StatusReport',
            entityId: draft.id,
            details: `Started a correction of a filed status report in project ${project.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'StatusReport', operation: 'created', summary: 'STATUS_REPORT_DRAFTED' },
            metadata: { projectId: project.id, definitionId: row.definitionId, ...periodOf(row), revision: row.revision + 1, correctsReportId: row.id },
        });
        return readStatusReportInTx(db, ctx, draft.id, now);
    });
}
