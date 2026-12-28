/**
 * The PM module's export, page by page (Islestone module 8.3a), contract
 * `inflect-pm-export/1`.
 *
 * The one reader behind both doors: the Platform's owner export
 * (`src/app-layer/usecases/module-owner-export.ts`), through the module's
 * declared exporter, and the module's own "Export everything"
 * (`./workspace-export-run.ts`). Each door asks who may take the export away
 * and records it; this file only reads, inside the READ ONLY transaction it is
 * handed, and writes nothing.
 *
 * ═══ WHAT IS IN IT ═══
 *
 * The workspace's own work, whole: every project that was not deleted, archived
 * ones too, with everything in it. What a person deleted is not in it, though the
 * module still keeps it for a while; nor is a personal view or dashboard, a draft
 * of a status report or a running timer, which are one person's own. The columns
 * of a row are in `src/lib/pm/export/shapes.ts`, and what is left out in
 * `./left-out.ts` beside it, each with its reason.
 *
 * ═══ PRIVATE PROJECTS (8.4b) ═══
 *
 * {@link exportedProject} is the ONE place that says which projects are in an
 * export: every kind below asks it for its project, its item's or its page's.
 *
 * ═══ PAGES ═══
 *
 * Each kind is read in the order of its key after the cursor, one row past the
 * page, so a page knows whether another follows. A page of the kinds that hold
 * whole documents ends early once it holds `DOCUMENT_BYTES` of them, so no page
 * is larger than that and one document.
 */
import { Prisma, Role } from '@prisma/client';

import { projectRowVisibilityWhere } from '@/app-layer/policies/pm/project-visibility';
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import { PageVersionRepository } from '@/app-layer/repositories/pm/PageVersionRepository';
import { TimeEntryRepository } from '@/app-layer/repositories/pm/TimeEntryRepository';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, internal } from '@/lib/errors/types';
import type { ModuleExportedBytes, ModuleExportPage, ModuleExportScope } from '@/lib/modules/export-types';
import { defaultPmRole } from '@/lib/modules/pm/contract/roles';
import { PM_EXPORT_KINDS, type PmExportKind } from '@/lib/modules/pm/exports';
import * as shapes from '@/lib/pm/export/shapes';
import { assertServable } from '@/lib/pm/files/servable';

/** The bytes of stored documents one page of `pages` or `page-versions` stops at. */
export const DOCUMENT_BYTES = 8 * 1024 * 1024;

/**
 * The projects in an export: every live one, archived and private ones too, each
 * private one with its people. Both doors serve only those who see every private
 * project (8.4b, `PRIVATE_PROJECT_ROLES` of the visibility policy): the module's own
 * asks `pm.export`, and the Platform's asks for the workspace's OWNER, who is always the
 * module's (`resolvePmRole`). Were question 36 of the plan answered "nobody but its
 * people", this is where `scope.userId`, the person it is read for, is asked about.
 */
export function exportedProject(_scope: ModuleExportScope): Prisma.ProjectWhereInput {
    return projectRowVisibilityWhere({ kind: 'ALL' }, { includeArchived: true });
}

const liveItem = (scope: ModuleExportScope): Prisma.WorkItemWhereInput => ({ deletedAt: null, project: exportedProject(scope) });
const livePage = (scope: ModuleExportScope): Prisma.PageWhereInput => ({ deletedAt: null, OR: [{ projectId: null }, { project: exportedProject(scope) }] });
const liveComment = (scope: ModuleExportScope): Prisma.PmCommentWhereInput => ({ deletedAt: null, OR: [{ workItem: liveItem(scope) }, { page: livePage(scope) }] });
/** The workspace's own, or a project's that is in the export. */
const ofWorkspaceOrProject = (scope: ModuleExportScope) => ({ OR: [{ projectId: null }, { project: exportedProject(scope) }] });

/** A file that was not removed, on something that is in the export. */
const exportedFile = (scope: ModuleExportScope): Prisma.AttachmentWhereInput => ({
    deletedAt: null,
    AND: [
        { OR: [{ commentId: null }, { comment: liveComment(scope) }, { pageComment: liveComment(scope) }] },
        {
            OR: [
                { workItem: liveItem(scope) },
                { page: livePage(scope) },
                { comment: liveComment(scope) },
                { pageComment: liveComment(scope) },
                { checkResult: { record: { project: exportedProject(scope) } } },
                { checklistRecord: { project: exportedProject(scope) } },
            ],
        },
    ],
});

/** The roles whose holders have a role in the module without being given one. */
const ROLES_WITH_THE_MODULE = Object.values(Role).filter((role) => defaultPmRole(role) !== null);

type Row = Record<string, unknown>;

/** What a kind's read is given: the row after which it starts, and how many to take. */
interface Asked {
    readonly tenantId: string;
    readonly cursor: string | null;
    readonly after: { id?: { gt: string } };
    readonly take: number;
}

interface Found {
    /** The rows as read, one past the page; or, with `next`, the page itself. */
    readonly rows: readonly Row[];
    /** The cursor after row `i`, where a row's `id` is not it. */
    readonly cursorAt?: (i: number) => string;
    /** The cursor after the page, `null` after the last, where the read worked it out. */
    readonly next?: string | null;
}

const BY_ID = { id: 'asc' } as const;

/** Of the asked ids, in order, those whose documents fit in one page: always one at least. */
function idsThatFit(ids: readonly string[], bytesOf: ReadonlyMap<string, number>): string[] {
    let sum = 0;
    let fit = 0;
    for (const id of ids) {
        sum += bytesOf.get(id) ?? 0;
        if (fit > 0 && sum > DOCUMENT_BYTES) break;
        fit += 1;
    }
    return ids.slice(0, fit);
}

/** The workspace's settings of the module, each area's as it is set; an area without a row is on its defaults and says so. */
async function readSettings(db: PrismaTx, { tenantId, cursor, take }: Asked): Promise<Found> {
    const where = { tenantId };
    const areas: [string, Row | null][] = [
        ['automation', await db.tenantAutomationSettings.findFirst({ where, select: shapes.AUTOMATION_SETTINGS })],
        ['calendar-sync', await db.tenantCalendarSettings.findFirst({ where, select: shapes.CALENDAR_SYNC_SETTINGS })],
        ['electrical-design', await db.tenantElectricalDesignSettings.findFirst({ where, select: shapes.ELECTRICAL_SETTINGS })],
        ['files', await db.tenantFileSettings.findFirst({ where, select: shapes.FILE_SETTINGS })],
        ['time', await db.tenantTimeSettings.findFirst({ where, select: shapes.TIME_SETTINGS })],
        ['workload', await db.tenantWorkloadSettings.findFirst({ where, select: shapes.WORKLOAD_SETTINGS })],
    ];
    // In the order of their names, as every other kind is in the order of its key.
    const asked = areas.filter(([id]) => cursor === null || id > cursor).slice(0, take);
    return { rows: asked.map(([id, set]) => ({ id, isDefault: set === null, ...set })) };
}

/** An item's old key is its project and number, so its cursor is both. */
function afterOldKey(cursor: string | null): Prisma.WorkItemKeyAliasWhereInput {
    if (cursor === null) return {};
    const at = cursor.lastIndexOf(':');
    const projectId = cursor.slice(0, at);
    const digits = cursor.slice(at + 1);
    if (at < 1 || !/^\d{1,9}$/.test(digits)) throw badCursor();
    const number = Number(digits);
    return { OR: [{ projectId: { gt: projectId } }, { projectId, number: { gt: number } }] };
}

/** A change's id is a whole number past JavaScript's range. */
function afterChange(cursor: string | null): Prisma.WorkItemTransitionWhereInput {
    if (cursor === null) return {};
    if (!/^\d{1,18}$/.test(cursor)) throw badCursor();
    return { id: { gt: BigInt(cursor) } };
}

const badCursor = () => badRequest('The cursor is not one this export gave.', { reason: 'MODULE_EXPORT_BAD_CURSOR' });

/**
 * Where a file is fetched, under the workspace's API address. The bytes are not in the
 * export: the address asks for a sign-in and a right to what the file is attached to,
 * and answers with a link that lives five minutes, so nothing in an export opens a
 * file by itself. It is the module's own route, which closes with the module; the
 * Platform's door hands the same file out by its id for as long as the export is open
 * ({@link findPmExportFile}).
 */
function fileAddress(file: { id: string; pageId: string | null }, recordId: string | null): string {
    if (recordId !== null) return `pm/checklist-records/${recordId}/files/${file.id}`;
    return file.pageId !== null ? `pm/pages/${file.pageId}/files/${file.id}` : `pm/files/${file.id}`;
}

type Read = (db: PrismaTx, scope: ModuleExportScope, asked: Asked) => Promise<Found>;

const rowsOf = async (rows: Promise<readonly Row[]>): Promise<Found> => ({ rows: await rows });

/** How each kind is read. Every one names the workspace itself, beside the row-level security of the transaction. */
const READS: Readonly<Record<PmExportKind, Read>> = {
    people: async (db, _scope, { tenantId, after, take }) => {
        const rows = await db.tenantMembership.findMany({
            where: { tenantId, ...after, OR: [{ role: { in: ROLES_WITH_THE_MODULE } }, { moduleRoles: { some: { module: 'PM' } } }] },
            select: { id: true, ...shapes.PERSON },
            orderBy: BY_ID,
            take,
        });
        return {
            // Every other row names a person by their user id, so that is the row's id.
            rows: rows.map((r) => ({ id: r.userId, name: r.user.name, email: r.user.email, status: r.status, workspaceRole: r.role, moduleRole: r.moduleRoles[0]?.role ?? defaultPmRole(r.role), joinedAt: r.createdAt })),
            cursorAt: (i) => rows[i]!.id,
        };
    },
    firms: async (db, _scope, { tenantId, after, take }) => {
        const rows = await db.firm.findMany({ where: { tenantId, ...after }, select: shapes.FIRM, orderBy: BY_ID, take });
        return { rows: rows.map(({ firmName, people, ...firm }) => ({ ...firm, name: firmName, people: people.map((p) => ({ userId: p.userId, name: p.member.user.name })) })) };
    },
    settings: (db, _scope, asked) => readSettings(db, asked),
    teams: (db, _scope, { tenantId, after, take }) => rowsOf(db.team.findMany({ where: { tenantId, ...after }, select: shapes.TEAM, orderBy: BY_ID, take })),
    calendars: (db, _scope, { tenantId, after, take }) => rowsOf(db.workingCalendar.findMany({ where: { tenantId, ...after }, select: shapes.CALENDAR, orderBy: BY_ID, take })),
    cycles: (db, _scope, { tenantId, after, take }) => rowsOf(db.cycle.findMany({ where: { tenantId, ...after }, select: shapes.CYCLE, orderBy: BY_ID, take })),
    'item-types': (db, _scope, { tenantId, after, take }) => rowsOf(db.workItemType.findMany({ where: { tenantId, ...after }, select: shapes.ITEM_TYPE, orderBy: BY_ID, take })),
    'type-fields': (db, scope, { tenantId, after, take }) =>
        rowsOf(db.workItemTypeField.findMany({ where: { tenantId, ...after, ...ofWorkspaceOrProject(scope) }, select: shapes.TYPE_FIELD, orderBy: BY_ID, take })),
    labels: (db, _scope, { tenantId, after, take }) => rowsOf(db.label.findMany({ where: { tenantId, ...after, deletionStartedAt: null }, select: shapes.LABEL, orderBy: BY_ID, take })),
    'recipient-lists': (db, scope, { tenantId, after, take }) =>
        rowsOf(db.recipientList.findMany({ where: { tenantId, ...after, ...ofWorkspaceOrProject(scope) }, select: shapes.RECIPIENT_LIST, orderBy: BY_ID, take })),
    goals: (db, _scope, { tenantId, after, take }) => rowsOf(db.goal.findMany({ where: { tenantId, ...after, deletedAt: null }, select: shapes.GOAL, orderBy: BY_ID, take })),
    initiatives: (db, _scope, { tenantId, after, take }) => rowsOf(db.initiative.findMany({ where: { tenantId, ...after, deletedAt: null }, select: shapes.INITIATIVE, orderBy: BY_ID, take })),
    projects: (db, scope, { tenantId, after, take }) => rowsOf(db.project.findMany({ where: { AND: [{ tenantId, ...after }, exportedProject(scope)] }, select: shapes.PROJECT, orderBy: BY_ID, take })),
    'key-prefixes': async (db, scope, { tenantId, cursor, take }) => {
        // No key to the project: the row outlives it. So the projects are asked beside it.
        const found = await db.projectKeyPrefix.findMany({ where: { tenantId, ...(cursor === null ? {} : { prefix: { gt: cursor } }) }, select: shapes.KEY_PREFIX, orderBy: { prefix: 'asc' }, take });
        const live = await liveProjectIds(db, scope, found.map((r) => r.projectId));
        return keptOf(found, take, (r) => live.has(r.projectId), (r) => r.prefix);
    },
    milestones: (db, scope, { tenantId, after, take }) => rowsOf(db.milestone.findMany({ where: { tenantId, ...after, project: exportedProject(scope) }, select: shapes.MILESTONE, orderBy: BY_ID, take })),
    'custom-fields': (db, scope, { tenantId, after, take }) => rowsOf(db.customField.findMany({ where: { tenantId, ...after, project: exportedProject(scope) }, select: shapes.CUSTOM_FIELD, orderBy: BY_ID, take })),
    items: (db, scope, { tenantId, after, take }) => rowsOf(db.workItem.findMany({ where: { tenantId, ...after, ...liveItem(scope) }, select: shapes.ITEM, orderBy: BY_ID, take })),
    'item-links': (db, scope, { tenantId, after, take }) => rowsOf(db.workItemLink.findMany({ where: { tenantId, ...after, workItem: liveItem(scope) }, select: shapes.ITEM_LINK, orderBy: BY_ID, take })),
    'item-relations': (db, scope, { tenantId, after, take }) =>
        rowsOf(db.workItemRelation.findMany({ where: { tenantId, ...after, from: liveItem(scope), to: liveItem(scope) }, select: shapes.ITEM_RELATION, orderBy: BY_ID, take })),
    'item-old-keys': async (db, scope, { tenantId, cursor, take }) => {
        const found = await db.workItemKeyAlias.findMany({ where: { tenantId, ...afterOldKey(cursor) }, select: shapes.ITEM_OLD_KEY, orderBy: [{ projectId: 'asc' }, { number: 'asc' }], take });
        const live = await liveItemIds(db, scope, found.map((r) => r.workItemId));
        return keptOf(found, take, (r) => live.has(r.workItemId), (r) => `${r.projectId}:${r.number}`);
    },
    'item-history': async (db, scope, { tenantId, cursor, take }) => {
        const found = await db.workItemTransition.findMany({ where: { tenantId, ...afterChange(cursor) }, select: shapes.ITEM_CHANGE, orderBy: BY_ID, take });
        const live = await liveItemIds(db, scope, found.map((r) => r.workItemId));
        return keptOf(found, take, (r) => live.has(r.workItemId), (r) => r.id.toString());
    },
    'imported-changes': async (db, scope, { tenantId, after, take }) => {
        const rows = await db.importedChange.findMany({ where: { tenantId, ...after, workItem: liveItem(scope) }, select: shapes.IMPORTED_CHANGE, orderBy: BY_ID, take });
        return { rows: rows.map(({ changeEncrypted, ...r }) => ({ ...r, changeJson: changeEncrypted })) };
    },
    repeats: (db, scope, { tenantId, after, take }) => rowsOf(db.workItemRecurrence.findMany({ where: { tenantId, ...after, source: liveItem(scope) }, select: shapes.REPEAT, orderBy: BY_ID, take })),
    reviews: (db, scope, { tenantId, after, take }) => rowsOf(db.workItemReviewRound.findMany({ where: { tenantId, ...after, workItem: liveItem(scope) }, select: shapes.REVIEW, orderBy: BY_ID, take })),
    comments: (db, scope, { tenantId, after, take }) => rowsOf(db.pmComment.findMany({ where: { tenantId, ...after, ...liveComment(scope) }, select: shapes.COMMENT, orderBy: BY_ID, take })),
    mentions: (db, scope, { tenantId, after, take }) =>
        rowsOf(
            db.mention.findMany({
                where: {
                    tenantId,
                    ...after,
                    AND: [{ OR: [{ workItem: liveItem(scope) }, { page: livePage(scope) }] }, { OR: [{ commentId: null }, { comment: liveComment(scope) }, { pageComment: liveComment(scope) }] }],
                },
                select: shapes.MENTION,
                orderBy: BY_ID,
                take,
            }),
        ),
    pages: async (db, scope, { tenantId, after, take }) => {
        const ids = (await db.page.findMany({ where: { tenantId, ...after, ...livePage(scope) }, select: { id: true }, orderBy: BY_ID, take })).map((r) => r.id);
        const asked = ids.slice(0, take - 1);
        const fit = idsThatFit(asked, await PageContentRepository.storedBytes(db, { tenantId }, asked));
        const rows = await db.page.findMany({ where: { tenantId, id: { in: fit } }, select: shapes.PAGE, orderBy: BY_ID, take: take - 1 });
        return { rows, next: ids.length > fit.length ? fit[fit.length - 1]! : null };
    },
    'page-versions': async (db, scope, { tenantId, after, take }) => {
        const ids = await PageVersionRepository.exportIds(db, { tenantId }, { ...after, page: livePage(scope) }, take);
        const asked = ids.slice(0, take - 1);
        const fit = idsThatFit(asked, await PageVersionRepository.storedBytes(db, { tenantId }, asked));
        const rows = await PageVersionRepository.exportRows(db, { tenantId }, fit, shapes.PAGE_VERSION);
        return { rows, next: ids.length > fit.length ? fit[fit.length - 1]! : null };
    },
    files: async (db, scope, { tenantId, after, take }) => {
        const rows = await db.attachment.findMany({
            where: { tenantId, ...after, ...exportedFile(scope) },
            select: { ...shapes.FILE, checkResult: { select: { recordId: true } } },
            orderBy: BY_ID,
            take,
        });
        return { rows: rows.map(({ checkResult, ...r }) => ({ ...r, address: fileAddress(r, checkResult?.recordId ?? r.checklistRecordId) })) };
    },
    'time-entries': (db, scope, { tenantId, after, take }) =>
        rowsOf(TimeEntryRepository.exportRows(db, { tenantId }, { ...after, minutes: { not: null }, project: exportedProject(scope) }, shapes.TIME_ENTRY, take)),
    timesheets: (db, _scope, { tenantId, after, take }) => rowsOf(db.timesheet.findMany({ where: { tenantId, ...after }, select: shapes.TIMESHEET, orderBy: BY_ID, take })),
    rates: (db, scope, { tenantId, after, take }) => rowsOf(db.billableRate.findMany({ where: { tenantId, ...after, ...ofWorkspaceOrProject(scope) }, select: shapes.RATE, orderBy: BY_ID, take })),
    capacity: (db, _scope, { tenantId, after, take }) => rowsOf(db.memberCapacity.findMany({ where: { tenantId, ...after }, select: shapes.CAPACITY, orderBy: BY_ID, take })),
    'time-off': (db, _scope, { tenantId, after, take }) => rowsOf(db.timeOff.findMany({ where: { tenantId, ...after }, select: shapes.TIME_OFF, orderBy: BY_ID, take })),
    checklists: (db, scope, { tenantId, after, take }) => rowsOf(db.checklist.findMany({ where: { tenantId, ...after, ...ofWorkspaceOrProject(scope) }, select: shapes.CHECKLIST, orderBy: BY_ID, take })),
    'checklist-versions': (db, scope, { tenantId, after, take }) =>
        rowsOf(db.checklistVersion.findMany({ where: { tenantId, ...after, checklist: ofWorkspaceOrProject(scope) }, select: shapes.CHECKLIST_VERSION, orderBy: BY_ID, take })),
    'checklist-records': (db, scope, { tenantId, after, take }) =>
        rowsOf(db.checklistRecord.findMany({ where: { tenantId, ...after, project: exportedProject(scope) }, select: shapes.CHECKLIST_RECORD, orderBy: BY_ID, take })),
    'intake-forms': (db, scope, { tenantId, after, take }) => rowsOf(db.intakeForm.findMany({ where: { tenantId, ...after, project: exportedProject(scope) }, select: shapes.INTAKE_FORM, orderBy: BY_ID, take })),
    'intake-requests': (db, scope, { tenantId, after, take }) => rowsOf(db.intakeRequest.findMany({ where: { tenantId, ...after, project: exportedProject(scope) }, select: shapes.INTAKE_REQUEST, orderBy: BY_ID, take })),
    'status-report-definitions': (db, scope, { tenantId, after, take }) =>
        rowsOf(db.statusReportDefinition.findMany({ where: { tenantId, ...after, project: exportedProject(scope) }, select: shapes.STATUS_REPORT_DEFINITION, orderBy: BY_ID, take })),
    'status-reports': (db, scope, { tenantId, after, take }) =>
        rowsOf(db.statusReport.findMany({ where: { tenantId, ...after, filedAt: { not: null }, project: exportedProject(scope) }, select: shapes.STATUS_REPORT, orderBy: BY_ID, take })),
    'automation-rules': (db, scope, { tenantId, after, take }) =>
        rowsOf(db.pmAutomationRule.findMany({ where: { tenantId, ...after, deletedAt: null, ...ofWorkspaceOrProject(scope) }, select: shapes.AUTOMATION_RULE, orderBy: BY_ID, take })),
    'item-templates': (db, scope, { tenantId, after, take }) => rowsOf(db.workItemTemplate.findMany({ where: { tenantId, ...after, project: exportedProject(scope) }, select: shapes.ITEM_TEMPLATE, orderBy: BY_ID, take })),
    'project-templates': (db, _scope, { tenantId, after, take }) => rowsOf(db.projectTemplate.findMany({ where: { tenantId, ...after }, select: shapes.PROJECT_TEMPLATE, orderBy: BY_ID, take })),
    views: (db, scope, { tenantId, after, take }) => rowsOf(db.savedView.findMany({ where: { tenantId, ...after, visibility: 'SHARED', ...ofWorkspaceOrProject(scope) }, select: shapes.VIEW, orderBy: BY_ID, take })),
    dashboards: (db, _scope, { tenantId, after, take }) => rowsOf(db.dashboard.findMany({ where: { tenantId, ...after, visibility: 'SHARED' }, select: shapes.DASHBOARD, orderBy: BY_ID, take })),
    webhooks: (db, scope, { tenantId, after, take }) => rowsOf(db.webhook.findMany({ where: { tenantId, ...after, deletedAt: null, ...ofWorkspaceOrProject(scope) }, select: shapes.WEBHOOK, orderBy: BY_ID, take })),
    equipment: (db, _scope, { tenantId, after, take }) => rowsOf(db.electricalEquipment.findMany({ where: { tenantId, ...after }, select: shapes.EQUIPMENT, orderBy: BY_ID, take })),
    'agent-sessions': (db, scope, { tenantId, after, take }) => rowsOf(db.delegateSession.findMany({ where: { tenantId, ...after, workItem: liveItem(scope) }, select: shapes.AGENT_SESSION, orderBy: BY_ID, take })),
    'agent-entries': (db, scope, { tenantId, after, take }) =>
        rowsOf(db.delegateEntry.findMany({ where: { tenantId, ...after, session: { workItem: liveItem(scope) } }, select: shapes.AGENT_ENTRY, orderBy: BY_ID, take })),
    imports: (db, _scope, { tenantId, after, take }) => rowsOf(db.workImport.findMany({ where: { tenantId, ...after }, select: shapes.IMPORT, orderBy: BY_ID, take })),
    'imported-records': (db, _scope, { tenantId, after, take }) => rowsOf(db.importedEntity.findMany({ where: { tenantId, ...after, undoneAt: null }, select: shapes.IMPORTED_RECORD, orderBy: BY_ID, take })),
};

async function liveProjectIds(db: PrismaTx, scope: ModuleExportScope, ids: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await db.project.findMany({ where: { AND: [{ tenantId: scope.tenantId, id: { in: [...new Set(ids)] } }, exportedProject(scope)] }, select: { id: true }, take: ids.length });
    return new Set(rows.map((r) => r.id));
}

async function liveItemIds(db: PrismaTx, scope: ModuleExportScope, ids: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await db.workItem.findMany({ where: { tenantId: scope.tenantId, id: { in: [...new Set(ids)] }, ...liveItem(scope) }, select: { id: true }, take: ids.length });
    return new Set(rows.map((r) => r.id));
}

/** A page of rows read with one past it, of which some are left out: the cursor is the last row READ, so a page may be short, or empty, and still not the last. */
function keptOf<T extends Row>(found: readonly T[], take: number, keep: (row: T) => boolean, keyOf: (row: T) => string): Found {
    const more = found.length === take;
    const page = more ? found.slice(0, -1) : found;
    return { rows: page.filter(keep), next: more ? keyOf(page[page.length - 1]!) : null };
}

const isKind = (kind: string): kind is PmExportKind => (PM_EXPORT_KINDS as readonly string[]).includes(kind);

/** One page of one kind, at most `take` rows. */
export async function readPmExportPage(db: PrismaTx, scope: ModuleExportScope, kind: string, cursor: string | null, take: number): Promise<ModuleExportPage> {
    if (!isKind(kind)) throw internal(`Unknown PM export kind: ${kind}`);
    const found = await READS[kind](db, scope, { tenantId: scope.tenantId, cursor, after: cursor === null ? {} : { id: { gt: cursor } }, take: take + 1 });
    if (found.next !== undefined) return { rows: found.rows.map(shapes.plainRow), nextCursor: found.next };
    const page = found.rows.slice(0, take);
    const cursorAt = found.cursorAt ?? ((i: number) => String(page[i]!.id));
    return { rows: page.map(shapes.plainRow), nextCursor: found.rows.length > take ? cursorAt(take - 1) : null };
}

/**
 * One file of the kind `files`, for the Platform's door to hand out (8.1b): exactly the
 * rows that kind gives, asked again for this one. A file still being checked or held is
 * refused, as the module's own routes refuse it. The bytes are read after the
 * transaction, by the one usecase that reads them.
 */
export async function findPmExportFile(db: PrismaTx, scope: ModuleExportScope, fileId: string): Promise<{ read: () => Promise<ModuleExportedBytes> } | null> {
    const { tenantId } = scope;
    const file = await FileRepository.exportedFile(db, { tenantId }, { id: fileId, ...exportedFile(scope) });
    if (!file) return null;
    assertServable(file);
    return {
        read: async () => {
            const { readExportedFile } = await import('./attachment');
            return readExportedFile({ tenantId }, file);
        },
    };
}
