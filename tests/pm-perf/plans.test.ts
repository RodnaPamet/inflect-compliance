/**
 * The PM module's plan checks, on the seeded database (Islestone; module map,
 * F3; Islestone's owner decisions 168 and 830, its Hardening H2a).
 *
 *   npx tsx scripts/pm-seed-scale/seed.ts --shape 10k
 *   PM_PERF_SHAPE=10k npm run test:pm-perf
 *
 * Every query in `PM_PLAN_CHECKED_QUERIES` runs through its real repository
 * method as `app_user` under row-level security, in the module's read
 * transaction, as the heavy workspace's owner; its captured plans read no
 * guarded table with a sequential scan, use the indexes the entry names,
 * search the indexes it names on their columns, and touch at most the shape's
 * buffer budget. Before any query, the run proves the seed holds its shape and
 * that the capture sees a statement under row-level security, so a run that
 * measured nothing fails.
 *
 * Each feature area adds its queries and their runners here (A2b the work
 * items, with Islestone's runners of the same names).
 */
import { mkdirSync, writeFileSync } from 'node:fs';

import { capturePlans } from './plan-env';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { prisma } from '@/lib/prisma';

import { PDF_WINDOW_MS } from '@/app-layer/usecases/pm/checklist-record-pdf-queue';
import { projectPrefix, shapeOf, type Shape } from '../../scripts/pm-seed-scale/shapes';
import { verifyShape } from '../../scripts/pm-seed-scale/seed';

import { conditionMisses, judgePlans, type CapturedPlan, type PlanVerdict } from './plan-capture';
import { epochDayToDate, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { AutomationEventRepository } from '@/app-layer/repositories/pm/AutomationEventRepository';
import { AutomationExecutionRepository } from '@/app-layer/repositories/pm/AutomationExecutionRepository';
import { AutomationRuleRepository } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import { IntakeRepository } from '@/app-layer/repositories/pm/IntakeRepository';
import { PageVersionRepository } from '@/app-layer/repositories/pm/PageVersionRepository';
import { PmInboxRepository } from '@/app-layer/repositories/pm/PmInboxRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { TimesheetRepository } from '@/app-layer/repositories/pm/TimesheetRepository';
import { WebhookRepository } from '@/app-layer/repositories/pm/WebhookRepository';
import { WorkItemMemberRepository } from '@/app-layer/repositories/pm/WorkItemMemberRepository';
import { KNOWLEDGE_KINDS, KnowledgeSourceRepository } from '@/app-layer/repositories/pm/KnowledgeSourceRepository';
import { AUTOMATION_ANALYTICS_MAX_ROWS } from '@/app-layer/usecases/pm/automation-analytics';
import { PAGE_VERSION_COMPACTION_BATCH } from '@/app-layer/usecases/pm/page-version-compaction';
import { PAGE_VERSION_AUTOMATIC_CAP, PAGE_VERSION_KEEP_ALL_DAYS } from '@/app-layer/domain/pm/page-version';
import { AttachmentSearchVectorRepository } from '@/app-layer/repositories/pm/AttachmentSearchVectorRepository';
import { FileRepository, onItem, onPage } from '@/app-layer/repositories/pm/FileRepository';
import { CommentEmailRepository } from '@/app-layer/repositories/pm/CommentEmailRepository';
import { ImportedChangeRepository, ImportedEntityRepository, ImportStagedRepository } from '@/app-layer/repositories/pm/ImportRepository';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { ChecklistRepository } from '@/app-layer/repositories/pm/ChecklistRepository';
import { FirstStepsRepository } from '@/app-layer/repositories/pm/FirstStepsRepository';
import { DashboardRepository } from '@/app-layer/repositories/pm/DashboardRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectHoldingsRepository } from '@/app-layer/repositories/pm/ProjectHoldingsRepository';
import { ProjectRepository, withTeam } from '@/app-layer/repositories/pm/ProjectRepository';
import { ReviewRepository } from '@/app-layer/repositories/pm/ReviewRepository';
import { TimeEntryRepository } from '@/app-layer/repositories/pm/TimeEntryRepository';
import { listSortSpec, WorkItemRepository, type WorkItemFilters } from '@/app-layer/repositories/pm/WorkItemRepository';
import { INBOX_COUNT_CAP } from '@/lib/modules/pm/inbox';
import { DelegateRepository } from '@/app-layer/repositories/pm/DelegateRepository';
import { SEARCH_MATCH_CAP, SearchVectorRepository } from '@/app-layer/repositories/pm/SearchVectorRepository';
import { WorkItemRelationRepository } from '@/app-layer/repositories/pm/WorkItemRelationRepository';
import { WorkloadRepository } from '@/app-layer/repositories/pm/WorkloadRepository';
import { WorkItemTransitionRepository, type RecordScope } from '@/app-layer/repositories/pm/WorkItemTransitionRepository';
import { wordsQuery } from '@/app-layer/domain/pm/intake-similar';
import { MODULE_AGENTS_MAX } from '@/app-layer/usecases/module-agents';
import { getAnalyticsCounts, getDurations, getFlow, getThroughput } from '@/app-layer/usecases/pm/analytics';
import { getForecast, type ForecastQuery } from '@/app-layer/usecases/pm/analytics-forecast';
import { syncWindow } from '@/app-layer/usecases/pm/calendar-sync-run';
import { readPmExportPage } from '@/app-layer/usecases/pm/owner-export';
import { getTimeWaiting } from '@/app-layer/usecases/pm/analytics-waiting';
import { ITEM_TITLES_COMPARED, ITEMS_COMPARED, REQUESTS_COMPARED } from '@/app-layer/usecases/pm/intake-similar';
import { getWorkItemCalendar } from '@/app-layer/usecases/pm/work-item-calendar';
import { getWorkItemTimeline } from '@/app-layer/usecases/pm/work-item-timeline';
import { getWorkload, getWorkloadCell } from '@/app-layer/usecases/pm/workload';
import { resolveWorkingCalendars } from '@/app-layer/usecases/pm/working-calendar';
import { firmKey } from '@/lib/pm/firms/firm';
import { addDays, dateOnlyValue, weekStartOf } from '@/lib/pm/time/week';
import { sortValuesOf, type SortCursor } from '@/lib/pm/pagination';
import type { ListSort } from '@/lib/pm/work-items/list-sorts';
import { CommentRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { PAGE_COMMENTS_MAX, PageCommentRepository } from '@/app-layer/repositories/pm/PageCommentRepository';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import { PageItemMentionRepository } from '@/app-layer/repositories/pm/PageItemMentionRepository';
import { PageRepository, PAGE_SUBTREE_CAP } from '@/app-layer/repositories/pm/PageRepository';
import { PageSearchVectorRepository } from '@/app-layer/repositories/pm/PageSearchVectorRepository';
import { PAGE_CHILDREN_PAGE } from '@/lib/pm/pages/types';
import { MENTIONING_PAGES_MAX, WORK_ITEM_REFS_MAX } from '@/lib/pm/work-items/refs';
import { mostAttachedItem, mostAttachedPage } from '../../scripts/pm-seed-scale/attachments';
import { seededRecords } from '../../scripts/pm-seed-scale/checklists';
import { seededCommentAddress } from '../../scripts/pm-seed-scale/comment-email';
import { seededImport } from '../../scripts/pm-seed-scale/imports';
import { busiestPage } from '../../scripts/pm-seed-scale/page-comments';
import { mostNamedItem } from '../../scripts/pm-seed-scale/references';
import { SEEDED } from '../../scripts/pm-seed-scale/work';
import { ROADMAP_PROJECT_LIMIT } from '@/lib/pm/goals/roadmap';
import { CALENDAR_SYNC_ITEM_LIMIT } from '@/lib/pm/calendar-sync/types';
import { CALENDAR_ITEM_LIMIT } from '@/lib/pm/work-items/calendar';
import { TIMELINE_CONTEXT_LIMIT, TIMELINE_ITEM_LIMIT } from '@/lib/pm/work-items/timeline';
import { SORT_KEY_REBALANCE_LENGTH } from '@/app-layer/domain/pm/fractional-index';
import { dueDatesRemindedOn } from '@/app-layer/domain/pm/work-item-due';
import type { ForecastResponse } from '@/lib/pm/analytics/types';
import { bufferBudgetAt, PM_PLAN_CHECKED_QUERIES } from './plan-checked-queries';
import { seededOwner } from './seeded-owner';

jest.setTimeout(300_000);

type Runner = (db: PrismaTx, ctx: RequestContext) => Promise<unknown>;

/** The seeded rows a runner names (`scripts/pm-seed-scale/work.ts`), read once. */
interface PerfWorld {
    /** The second project; `bigProjectId` is the largest (at 100k, 20,000 items beside its 4,211). */
    projectId: string;
    bigProjectId: string;
    labelId: string;
    /** The big project's team's Todo. */
    stateId: string;
    heavyUserId: string;
    /** The firm the most items wait on (8.4h). */
    firmId: string;
    /** The big project's first item, a parent of four sub-items. */
    itemId: string;
    /** A sub-item of a sub-item of `itemId`. */
    leafId: string;
    deletionId: string;
    /** `projectId`'s Stage field (a select, A5b) and its first option. */
    selectFieldId: string;
    optionId: string;
    /** The big project's team's running cycle (A6a). */
    cycleId: string;
    /** `projectId`'s first milestone (A7a), as Islestone's checks name it. */
    milestoneId: string;
    /** The big project's team, which has its own working calendar (A14). */
    teamId: string;
    /** An item that blocks others, and a hundred items of its project (A15). */
    blockingId: string;
    blockedIds: string[];
    /** `projectId`'s first top-level page with subpages, and one of its deepest pages (A24). */
    pageParentId: string;
    pageLeafId: string;
    /** The item the most pages name, and a hundred items pages name (A26a). */
    mentionedItemId: string;
    /** A26b: the page with the most comments. */
    commentedPageId: string;
    /** A31b: the item with the most files, its comments' included. */
    attachedItemId: string;
    /** A32a: the page with the most files, its comments' included. */
    attachedPageId: string;
    namedItemIds: string[];
    /** A full week of the heavy member's (its Monday), and the item with the most time (A19c). */
    timeWeek: string;
    timeItemId: string;
    /** `projectId`'s 30-check checklist, its 300-check record, and an item a record was run against (A33b). */
    checklistId: string;
    recordId: string;
    recordItemId: string;
    /** The seed's completed import, its source and a chunk's names in it (A39a). */
    imported: NonNullable<Awaited<ReturnType<typeof seededImport>>>;
    /** A live comment address that received a reply (A38a). */
    commentAddress: NonNullable<Awaited<ReturnType<typeof seededCommentAddress>>>;
    /** A41a: every goal, the rule and the webhook with the most in their logs, the page with the most versions, and fifty members. */
    goalIds: string[];
    goalProjectIds: string[];
    ruleId: string;
    webhookId: string;
    versionedPageId: string;
    memberIds: string[];
    /** 6.5b2: a hundred live pages. */
    pageIds: string[];
}

const page = (order: ListSort = 'manual', cursor?: SortCursor) => ({ limit: 50, sort: listSortSpec(order), cursor, today: new Date() });
/** What a list's own budget holds: its page without the count of its items' files, which "list: the page's paperclip counts" measures. */
async function withoutFiles<T>(read: () => Promise<T>): Promise<T> {
    const { PM_FILES } = process.env;
    delete process.env.PM_FILES;
    try {
        return await read();
    } finally {
        if (PM_FILES !== undefined) process.env.PM_FILES = PM_FILES;
    }
}
const list = (filters: WorkItemFilters, order: ListSort = 'manual'): Runner => async (db, c) => {
    const projects = await visibleProjects(c, db);
    return withoutFiles(() => WorkItemRepository.list(db, c, projects, filters, page(order)));
};
const open = 'BACKLOG,UNSTARTED,STARTED';
/** The words every content search asks (A11): two common Bulgarian words of the seed's texts, stemmed. */
const CONTENT_QUERY = 'задачата проекта';
/**
 * What a request asks the text search for, two words at a time (7.2a). Five words, not the eight it may be: each word of
 * the seed stands in one text of six, and for eight of them the planner reads the workspace's texts, a third of which match.
 */
const REQUEST_WORDS = 'клиентът проект стар град община';
const LIKE_REQUEST = wordsQuery({ title: REQUEST_WORDS, text: null }, [], new Map(REQUEST_WORDS.split(' ').map((word) => [word, [word]])));
/** A word of a twelfth of the seeded file names (`scripts/pm-seed-scale/attachments.ts`). */
const FILE_NAME_QUERY = 'договор';

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
/** The latest day the morning's reminders read. */
const soon = () => daysAgo(-3);

let w: PerfWorld;

/** The 42 days around today, date-only: the window the calendar first asks for (A17). */
function monthGrid(): { from: Date; to: Date } {
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    return { from: new Date(today - 14 * 86_400_000), to: new Date(today + 27 * 86_400_000) };
}

const DAY_MS = 86_400_000;
/** The Analytics page's default window (A22): the twelve weeks ending today, in UTC days, read now. */
const analyticsWindow = () => {
    const to = new Date((Math.floor(Date.now() / DAY_MS) + 1) * DAY_MS);
    return { from: new Date(to.getTime() - 84 * DAY_MS), to, asOf: new Date(), tz: 'UTC' };
};
/** An analytics read's scope: recorded filters as given, no filter on current values. */
const recordScope = async (db: PrismaTx, c: RequestContext, over: Partial<RecordScope> = {}): Promise<RecordScope> => ({
    visibility: await visibleProjects(c, db),
    projectIds: null,
    teamIds: null,
    cycle: null,
    milestone: null,
    itemIds: null,
    ...over,
});

/** One runner per listed query, by name. */
const RUNNERS: Record<string, Runner> = {
    'my work: which first steps are done': async (db, c) => FirstStepsRepository.standing(db, c, await visibleProjects(c, db)),
    // As the list's filters are resolved (`resolveListFiltersInTx`): stemmed titles and contents, then the substring, then the list.
    'list: q (titles, stemmed titles, contents)': async (db, c) => {
        const v = await visibleProjects(c, db);
        const titles = await WorkItemRepository.titleFullTextIds(db, c, v, CONTENT_QUERY, SEARCH_MATCH_CAP);
        const contents = (await SearchVectorRepository.matchItems(db, c, v, CONTENT_QUERY, SEARCH_MATCH_CAP)).matches;
        const substring = await WorkItemRepository.titleSubstringIds(db, c, v, CONTENT_QUERY, SEARCH_MATCH_CAP);
        const fullTextMatchIds = [...new Set([...titles, ...contents.map((m) => m.workItemId)])];
        const titleSubstringMatchIds = substring.length < SEARCH_MATCH_CAP ? substring : undefined;
        return WorkItemRepository.list(db, c, v, { q: CONTENT_QUERY, fullTextMatchIds, titleSubstringMatchIds }, page('manual'));
    },
    // As `searchWorkspace` reads them: the candidates, then their rows by id.
    'search: titles (trigram and full text)': async (db, c) => {
        const v = await visibleProjects(c, db);
        const hits = await WorkItemRepository.searchTitleIds(db, c, v, 'проект', { limit: 20 });
        return WorkItemRepository.findSearchRows(db, c, v, hits.map((h) => h.id));
    },
    'search: contents and snippets': async (db, c) => {
        const v = await visibleProjects(c, db);
        const hits = (await SearchVectorRepository.matchItems(db, c, v, CONTENT_QUERY, 20)).matches;
        await WorkItemRepository.findSearchRows(db, c, v, hits.map((h) => h.workItemId));
        return WorkItemRepository.searchSnippetSources(db, c, v, {
            descriptionItemIds: hits.filter((h) => h.commentId === null).slice(0, 5).map((h) => h.workItemId),
            commentIds: hits.flatMap((h) => (h.commentId ? [h.commentId] : [])).slice(0, 5),
        });
    },
    // One page of each kind through the keyset (after 'c', before every id): a page reads its own rows only.
    'job: the search-index rebuild': async (db, c) => {
        await SearchVectorRepository.staleDescriptionPage(db, c, 'c', { force: false });
        return SearchVectorRepository.staleCommentPage(db, c, 'c', { force: true });
    },
    'pages: titles (trigram and full text)': async (db, c) => {
        const v = await visibleProjects(c, db);
        const hits = await PageRepository.searchTitleIds(db, c, v, 'проект', { limit: 100 });
        return PageRepository.findSearchRows(db, c, v, hits.map((h) => h.id));
    },
    // As `searchPages` reads them: the content matches, their rows by id, the best hits' snippets.
    'search: page contents and snippets': async (db, c) => {
        const v = await visibleProjects(c, db);
        const hits = (await PageSearchVectorRepository.matchPages(db, c, v, CONTENT_QUERY, 20)).matches;
        await PageRepository.findSearchRows(db, c, v, hits.map((h) => h.pageId));
        await PageContentRepository.searchSnippetTexts(db, c, v, hits.filter((h) => h.commentId === null).slice(0, 5).map((h) => h.pageId));
        return PageCommentRepository.searchSnippetBodies(db, c, v, hits.flatMap((h) => (h.commentId ? [h.commentId] : [])).slice(0, 5));
    },
    // As `searchFiles` and `searchPageFiles` read them: the names' matches, the owners' rows, the matched names.
    'search: attachment names': async (db, c) => {
        const v = await visibleProjects(c, db);
        const { matches } = await AttachmentSearchVectorRepository.matchItems(db, c, v, FILE_NAME_QUERY, 20);
        await WorkItemRepository.findSearchRows(db, c, v, matches.map((m) => m.ownerId));
        return matches;
    },
    'search: page attachment names': async (db, c) => {
        const v = await visibleProjects(c, db);
        const { matches } = await AttachmentSearchVectorRepository.matchPages(db, c, v, FILE_NAME_QUERY, 20);
        await PageRepository.findSearchRows(db, c, v, matches.map((m) => m.ownerId));
        return matches;
    },
    // One page with each vector probed (a forced one never reads the vectors), then a whole page's names.
    "job: the search-index rebuild's attachment names": async (db, c) => {
        await AttachmentSearchVectorRepository.stalePage(db, c, 'c', { force: false });
        const page = await AttachmentSearchVectorRepository.stalePage(db, c, 'c', { force: true });
        return AttachmentSearchVectorRepository.names(db, c, page.ids);
    },
    "job: the search-index rebuild's pages": async (db, c) => {
        const bodies = await PageContentRepository.storedBodyPage(db, c, null, 500);
        await PageSearchVectorRepository.staleBodies(db, c, bodies.ids, { force: false });
        return PageSearchVectorRepository.staleCommentPage(db, c, null, { force: false });
    },
    'list: project, manual order': (db, c) => list({ projectId: w.projectId })(db, c),
    'list: project, by updated': (db, c) => list({ projectId: w.projectId }, 'updated')(db, c),
    'list: project, by created': (db, c) => list({ projectId: w.projectId }, 'created')(db, c),
    'list: project, by due date': (db, c) => list({ projectId: w.projectId }, 'due')(db, c),
    'list: project, by priority': (db, c) => list({ projectId: w.projectId }, 'priority')(db, c),
    'list: project, by key': (db, c) => list({ projectId: w.projectId }, 'key')(db, c),
    'list: workspace, two filters, by due date': (db, c) => list({ stateCategory: open, priority: 'HIGH,URGENT' }, 'due')(db, c),
    'list: project, custom-field filter': (db, c) =>
        list({ projectId: w.projectId, customFields: [{ field: { id: w.selectFieldId, type: 'SELECT' }, condition: { op: 'any', ids: [w.optionId], orEmpty: false } }] })(db, c),
    'list: project, sorted by a custom field': async (db, c) =>
        WorkItemRepository.listByCustomField(db, c, await visibleProjects(c, db), { projectId: w.projectId }, { limit: 50, field: { id: w.selectFieldId, type: 'SELECT' }, direction: 'asc', today: new Date() }),
    'list: project, second page (keyset)': async (db, c) => {
        const v = await visibleProjects(c, db);
        const spec = listSortSpec('manual');
        const first = await WorkItemRepository.list(db, c, v, { projectId: w.projectId }, page());
        const last = first[49]!;
        return WorkItemRepository.list(db, c, v, { projectId: w.projectId }, page('manual', { v: sortValuesOf(spec, last), id: last.id }));
    },
    'list: workspace, manual order': (db, c) => list({})(db, c),
    'list: project, label filter': (db, c) => list({ projectId: w.projectId, labelId: w.labelId })(db, c),
    'list: the Deleted view': async (db, c) => WorkItemRepository.listDeleted(db, c, await visibleProjects(c, db)),
    'board: one column (by state)': (db, c) => list({ projectId: w.bigProjectId, stateId: w.stateId })(db, c),
    // As the list's filters are resolved: the items waiting on the person, then the list of them (A41d).
    'my work: to review': async (db, c) => list({ reviewerId: 'me', reviewItemIds: (await ReviewRepository.itemIdsAsking(db, c, [c.userId]))! })(db, c),
    'my work: assigned': (db, c) => list({ assigneeId: w.heavyUserId, stateCategory: open })(db, c),
    'my work: created': (db, c) => list({ createdById: w.heavyUserId, stateCategory: open })(db, c),
    'my work: due soon': (db, c) => list({ assigneeId: w.heavyUserId, due: 'soon' })(db, c),
    'detail: the item': async (db, c) => WorkItemRepository.getById(db, c, await visibleProjects(c, db), w.itemId),
    'detail: comments': (db, c) => CommentRepository.list(db, c, w.itemId, { limit: 50 }),
    'detail: sub-items': async (db, c) => WorkItemRepository.listSubItems(db, c, await visibleProjects(c, db), w.itemId, { limit: 50 }),
    'detail: the subtree and ancestors': async (db, c) => {
        await WorkItemRepository.liveSubtree(db, c, [w.itemId]);
        await WorkItemRepository.subtreeHeight(db, c, w.itemId);
        return WorkItemRepository.ancestors(db, c, w.leafId);
    },
    'placement: sort keys around a position': async (db, c) => {
        const last = await WorkItemRepository.lastSortKey(db, c, w.projectId);
        const [row] = await WorkItemRepository.list(db, c, await visibleProjects(c, db), { projectId: w.projectId }, { ...page(), limit: 1 });
        await WorkItemRepository.nextSortKeyAfter(db, c, w.projectId, { sortKey: row!.sortKey, id: row!.id });
        // A restore's check for a key a live row holds (Islestone's issue #110).
        await WorkItemRepository.liveSortKeysAmong(db, c, w.projectId, [row!.sortKey, last ?? row!.sortKey]);
        return WorkItemRepository.prevSortKeyBefore(db, c, w.projectId, { sortKey: last ?? row!.sortKey, id: row!.id });
    },
    'deletion: a deletion group': (db, c) => WorkItemRepository.idsOfDeletion(db, c, w.deletionId),
    // One cycle here and one milestone below, as in Islestone's checks, which its budgets were measured on.
    'counts: cycles': async (db, c) => {
        await WorkItemRepository.cycleIdsInUse(db, c, [w.cycleId]);
        return WorkItemRepository.countsByCycle(db, c, await visibleProjects(c, db), [w.cycleId]);
    },
    "cycle delete: its items": async (db, c) => {
        await WorkItemRepository.rolloverCandidates(db, c, w.cycleId, 500);
        return WorkItemRepository.idsInCycleIncludingDeleted(db, c, w.cycleId, 5_001);
    },
    'counts: milestones': async (db, c) => WorkItemRepository.countsByMilestone(db, c, await visibleProjects(c, db), [w.milestoneId]),
    "job: the goal purge's unlinked items": (db, c) => WorkItemRepository.lockItemsNamingGoals(db, c, ['no-such-goal']),
    'counts: progress, the project path': async (db, c) => WorkItemRepository.countsByProjects(db, c, await visibleProjects(c, db), [w.projectId, w.bigProjectId]),
    'counts: progress, the direct goal path': async (db, c) => WorkItemRepository.countsByGoals(db, c, await visibleProjects(c, db), ['no-such-goal']),
    // Every visible project as `getRoadmap` reads them; the direct path names a goal no item names (the seed holds none).
    'roadmap: the aggregate (every project, both paths)': async (db, c) => {
        const v = await visibleProjects(c, db);
        const projects = await ProjectRepository.roadmapProjects(db, c, v, { initiativeIds: [], unlinked: true, liveInitiativeIds: [] }, ROADMAP_PROJECT_LIMIT + 1);
        return WorkItemRepository.roadmapAggregate(db, c, v, { projectIds: projects.map((p) => p.id), goalIds: ['no-such-goal'] });
    },
    'list: goal filter (project path or own goal)': (db, c) => list({ goalId: 'g', goalScope: { projectIds: [w.projectId], goalIds: ['no-such-goal'] } })(db, c),
    'list: initiative filter': (db, c) => list({ initiativeId: 'i', initiativeProjectIds: [w.projectId] })(db, c),
    'detail: the ancestry (one statement)': async (db, c) => WorkItemRepository.ancestry(db, c, await visibleProjects(c, db), w.leafId),
    'milestone delete: its items': (db, c) => WorkItemRepository.idsInMilestoneIncludingDeleted(db, c, w.milestoneId, 5_001),
    'list: workspace, waiting on a person': (db, c) => list({ waitingOnId: w.heavyUserId, stateCategory: open })(db, c),
    'list: workspace, waiting on a firm': (db, c) => list({ waitingOnId: firmKey(w.firmId), stateCategory: open })(db, c),
    "list: workspace, an agent's items": async (db, c) => list({ delegate: (await WorkItemRepository.delegateIdsInUse(db, c, await visibleProjects(c, db), 1))[0], stateCategory: open })(db, c),
    'list: the agents in use': async (db, c) => WorkItemRepository.delegateIdsInUse(db, c, await visibleProjects(c, db), MODULE_AGENTS_MAX),
    'my work: an agent asks you': async (db, c) => {
        const { rows } = await WorkItemRepository.listByQuestion(db, c, await visibleProjects(c, db), { agentAsks: 'me', stateCategory: open }, { limit: 50 });
        // The seed's owner has questions waiting (`scripts/pm-seed-scale/delegates.ts`): an empty page would check no plan.
        expect(rows.length).toBeGreaterThan(0);
        return rows;
    },
    'agent: the sessions it holds': async (db, c) => {
        const [agentId] = await WorkItemRepository.delegateIdsInUse(db, c, await visibleProjects(c, db), 1);
        return DelegateRepository.liveOfAgent(db, c, agentId!, 51);
    },
    'job: the live agent sessions': (db, c) => DelegateRepository.livePage(db, c, { afterId: null, take: 200 }),
    'job: the runs to stop': (db, c) => DelegateRepository.runsToStop(db, c, { take: 200 }),
    'templates: open items of a project': async (db, c) => WorkItemRepository.openItemsForTemplate(db, c, await visibleProjects(c, db), w.projectId, null, 200),
    "cycles: the burn-up's items and rows": async (db, c) => {
        const ids = await WorkItemTransitionRepository.itemIdsEverInCycle(db, c, w.cycleId);
        return WorkItemTransitionRepository.transitionsOf(db, c, ids.slice(0, 5_000), new Date());
    },
    'job: the purge sweep': (db, c) => WorkItemRepository.purgeableIds(db, c, new Date(Date.now() - 30 * 86_400_000), 500),
    'job: due reminders': (db, c) => WorkItemRepository.dueCandidates(db, c, dueDatesRemindedOn(new Date(new Date().toISOString().slice(0, 10))), null, 500),
    'job: automation rules on a due date': async (db, c) => {
        const today = toEpochDay(new Date());
        const window = { from: epochDayToDate(today - 1), to: epochDayToDate(today) };
        await WorkItemRepository.dueForAutomation(db, c, window, { kind: 'GRANTED', projectIds: [w.projectId] }, 2_001);
        return WorkItemRepository.dueForAutomation(db, c, window, { kind: 'ALL' }, 2_001);
    },
    'job: the daily digest': (db, c) => WorkItemRepository.digestDueItems(db, c, [w.heavyUserId], new Date(Date.now() + 3 * 86_400_000), 200),
    'job: a purged project': (db, c) => WorkItemRepository.projectItemIds(db, c, w.projectId, 500),
    'job: the sort-key rebalance': async (db, c) => {
        await WorkItemRepository.projectsNeedingRebalance(db, c, SORT_KEY_REBALANCE_LENGTH);
        return WorkItemRepository.orderedPageIncludingDeleted(db, c, w.projectId, undefined, 500);
    },
    // A15: a project's timeline, and what its first blocking item pushes (every candidate asked for, as a change of 100 does).
    'timeline: scope, count and context': async (db, c) => {
        const v = await visibleProjects(c, db);
        const rows = await WorkItemRepository.listForTimeline(db, c, v, { projectId: w.projectId }, { take: TIMELINE_ITEM_LIMIT + 1 });
        await WorkItemRepository.countForTimeline(db, c, v, { projectId: w.projectId });
        return WorkItemRepository.timelineContextRows(db, c, v, rows.slice(0, TIMELINE_CONTEXT_LIMIT).map((r) => r.id), TIMELINE_CONTEXT_LIMIT);
    },
    'timeline: what an item pushes': (db, c) => WorkItemRelationRepository.liveBlocksReach(db, c, w.blockingId, w.blockedIds),
    'schedule change: the versions it rests on (100 ids)': (db, c) => WorkItemRepository.versionsOf(db, c, w.namedItemIds),
    // A17: a month grid around today (42 days), as the calendar view first reads it.
    'calendar: workspace, a month grid': async (db, c) => {
        const v = await visibleProjects(c, db);
        await WorkItemRepository.listForCalendar(db, c, v, {}, { ...monthGrid(), take: CALENDAR_ITEM_LIMIT + 1 });
        await WorkItemRepository.countForCalendar(db, c, v, {}, monthGrid());
        return WorkItemRepository.countWithoutDueDate(db, c, v, {});
    },
    'calendar: project, a month grid': async (db, c) => {
        const v = await visibleProjects(c, db);
        await WorkItemRepository.listForCalendar(db, c, v, { projectId: w.projectId }, { ...monthGrid(), take: CALENDAR_ITEM_LIMIT + 1 });
        return WorkItemRepository.countWithoutDueDate(db, c, v, { projectId: w.projectId });
    },
    // A18a: the push window as a calendar sync run reads it, 30 days back and a year ahead.
    "calendar sync: a member's items and projects": async (db, c) => {
        const v = await visibleProjects(c, db);
        const window = syncWindow();
        await WorkItemRepository.listAssignedForCalendarSync(db, c, v, w.heavyUserId, { ...window, take: CALENDAR_SYNC_ITEM_LIMIT + 1 });
        await WorkItemRepository.countAssignedForCalendarSync(db, c, v, w.heavyUserId, window);
        return WorkItemRepository.projectsWithOpenAssigned(db, c, v, w.heavyUserId, 1_000);
    },
    // A22a: twelve weeks of the record, as the Analytics page first reads it.
    'analytics: completions in a window, workspace': async (db, c) => {
        await WorkItemTransitionRepository.completionsPerDay(db, c, await recordScope(db, c), analyticsWindow());
        return WorkItemTransitionRepository.windowCounts(db, c, await recordScope(db, c), analyticsWindow());
    },
    'analytics: completions in a window, one project': async (db, c) => WorkItemTransitionRepository.completionsPerDay(db, c, await recordScope(db, c, { projectIds: [w.projectId] }), analyticsWindow()),
    'analytics: the first start of completed items': async (db, c) =>
        WorkItemTransitionRepository.completionDurations(db, c, await recordScope(db, c, { projectIds: [w.projectId] }), analyticsWindow(), 50_001),
    'analytics: flow over a project': async (db, c) => {
        const window = analyticsWindow();
        const scope = await recordScope(db, c, { projectIds: [w.projectId] });
        const ids = await WorkItemTransitionRepository.flowItemIds(db, c, scope, window.asOf, 20_001);
        return WorkItemTransitionRepository.flowDeltas(db, c, scope, ids, { fromDay: Math.floor(window.from.getTime() / DAY_MS), end: window.to, asOf: window.asOf, tz: 'UTC', doneSince: window.from, measure: 'items' });
    },
    'analytics: the age of started items': async (db, c) =>
        WorkItemTransitionRepository.startedItemsByFirstStart(db, c, { ...(await recordScope(db, c, { projectIds: [w.projectId] })), includeArchived: false, initiativeProjectIds: null }, 2_000),
    'analytics: counts now and a filter on current values': async (db, c) => {
        const v = await visibleProjects(c, db);
        await WorkItemRepository.countsByCategory(db, c, v, { projectId: w.projectId }, null);
        return WorkItemRepository.idsMatchingCurrentValues(db, c, v, { labelId: w.labelId }, { take: 50_001 });
    },
    'analytics: waits over a project': async (db, c) => {
        const window = analyticsWindow();
        const spans = await ReviewRepository.reviewSpans(db, c, { start: window.from, asOf: window.asOf, itemIds: null, take: 50_001 });
        const reviewItemIds = [...new Set(spans.map((sp) => sp.workItemId))];
        const openReviewItemIds = [...new Set(spans.filter((sp) => sp.end === null).map((sp) => sp.workItemId))];
        return WorkItemTransitionRepository.waitSpans(db, c, await recordScope(db, c, { projectIds: [w.projectId] }), { start: window.from, asOf: window.asOf, itemLimit: 20_000, reviewItemIds, openReviewItemIds });
    },
    // 7.4a: the Status page's longest offered period, over the project the seed's record is thickest in.
    "status: a project's items in and out": (db, c) => WorkItemTransitionRepository.projectPlaceChanges(db, c, w.projectId, analyticsWindow(), 20_001),
    "status: a project's moved due dates": async (db, c) => {
        await WorkItemTransitionRepository.dueDatesRecorded(db, c, await visibleProjects(c, db), w.projectId, analyticsWindow());
        return WorkItemTransitionRepository.dueDateMoves(db, c, w.projectId, analyticsWindow(), 20_001);
    },
    "status: a project's blocked items": async (db, c) => {
        const rows = await WorkItemRelationRepository.blockedItems(db, c, w.projectId, 25);
        return WorkItemRelationRepository.openBlockersOf(db, c, await visibleProjects(c, db), rows.map((r) => r.id), 3);
    },
    // A23a: the forecast's own reads: the workspace's history, the largest project's items, and 64 weeks' record of a
    // project of an eighth of the items (Islestone's largest, which its budget is for, is a tenth at 10k).
    "forecast: the history's first recorded row, the workspace": async (db, c) => WorkItemTransitionRepository.firstRecordedAt(db, c, { visibility: await visibleProjects(c, db), projectIds: null, teamId: null }),
    'forecast: the open items per project': async (db, c) => WorkItemRepository.openCountsByProject(db, c, await visibleProjects(c, db), { projectId: w.bigProjectId }, null),
    "forecast: the record's completions of a project": async (db, c) => {
        const asOf = new Date();
        return WorkItemTransitionRepository.completionSpanRows(db, c, await recordScope(db, c, { projectIds: [w.projectId] }), { from: new Date(asOf.getTime() - 64 * 7 * DAY_MS), asOf }, 20_001);
    },
    "dashboards: a person's list": async (db, c) => DashboardRepository.list(db, c),
    'timeline: working calendars': async (db, c) => {
        await resolveWorkingCalendars(db, c, [w.teamId]);
        return resolveWorkingCalendars(db, c);
    },
    // A24: the project's tree, a parent with subpages, the workspace's tree, a deepest page's breadcrumb,
    // its top-level page's subtree and the project's Deleted list.
    "pages: a tree's top level (a project)": async (db, c) => {
        const rows = await PageRepository.children(db, c, { projectId: w.projectId, parentId: null }, PAGE_CHILDREN_PAGE + 1);
        return PageRepository.childCounts(db, c, rows.map((r) => r.id));
    },
    "pages: a page's subpages": async (db, c) => {
        const rows = await PageRepository.children(db, c, { projectId: w.projectId, parentId: w.pageParentId }, PAGE_CHILDREN_PAGE + 1);
        return PageRepository.childCounts(db, c, rows.map((r) => r.id));
    },
    "pages: the workspace's tree, top level": async (db, c) => {
        const rows = await PageRepository.children(db, c, { projectId: null, parentId: null }, PAGE_CHILDREN_PAGE + 1);
        return PageRepository.childCounts(db, c, rows.map((r) => r.id));
    },
    'pages: the breadcrumb (one statement)': (db, c) => PageRepository.chainUp(db, c, w.pageLeafId),
    'pages: a subtree (delete, move)': async (db, c) => {
        const top = (await PageRepository.chainUp(db, c, w.pageLeafId)).at(-1)!;
        return PageRepository.subtree(db, c, top.id, PAGE_SUBTREE_CAP + 1);
    },
    'pages: "Mentioned in pages" (the most named item)': async (db, c) =>
        PageItemMentionRepository.pagesNaming(db, c, await visibleProjects(c, db), w.mentionedItemId, MENTIONING_PAGES_MAX),
    // As `listWorkItems` reads them (A31b): the page, and beside it the count of its items' own files.
    "list: the page's paperclip counts": async (db, c) => WorkItemRepository.list(db, c, await visibleProjects(c, db), { projectId: w.projectId }, page('manual')),
    // As the detail reads them (A31b): the item's own files, then its first page of comments'.
    "attachments: an item's and its comments'": async (db, c) => {
        await FileRepository.listItemAttachments(db, c, w.attachedItemId);
        const comments = await CommentRepository.list(db, c, w.attachedItemId, { limit: 50 });
        return FileRepository.listCommentAttachments(db, c, onItem(w.attachedItemId), comments.map((x) => x.id));
    },
    // As the page reads them (A32a): its own files, then its comments'.
    "attachments: a page's and its comments'": async (db, c) => {
        await FileRepository.listPageAttachments(db, c, w.attachedPageId);
        const comments = await PageCommentRepository.listForPage(db, c, w.attachedPageId, PAGE_COMMENTS_MAX + 1);
        return FileRepository.listCommentAttachments(db, c, onPage(w.attachedPageId), comments.map((x) => x.id));
    },
    // The three pages as the purge takes them: every seeded file is clean and attached, and none was removed ninety days ago, so the cost is finding that out.
    'job: the attachment purge': async (db, c) => {
        await FileRepository.lockHeldFilesBefore(db, c, new Date(Date.now() - 90 * DAY_MS));
        await FileRepository.purgeRemovedAttachments(db, c, new Date(Date.now() - 90 * DAY_MS));
        return FileRepository.lockUnattachedFiles(db, c);
    },
    "pages: a page's comments": (db, c) => PageCommentRepository.listForPage(db, c, w.commentedPageId, PAGE_COMMENTS_MAX + 1),
    'live: the rows read (100 ids)': async (db, c) => WorkItemRepository.rowsByIds(db, c, await visibleProjects(c, db), w.namedItemIds),
    'refs: work items (100 ids)': async (db, c) => WorkItemRepository.refsByIds(db, c, await visibleProjects(c, db), w.namedItemIds),
    "pages: a tree's Deleted list": (db, c) => PageRepository.listDeletedRoots(db, c, w.projectId),
    "time: a person's week": (db, c) => TimeEntryRepository.listForPerson(db, c, w.heavyUserId, dateOnlyValue(w.timeWeek), dateOnlyValue(addDays(w.timeWeek, 6))),
    "time: a day's total and the running timer": async (db, c) => {
        await TimeEntryRepository.dayTotal(db, c, w.heavyUserId, dateOnlyValue(w.timeWeek));
        return TimeEntryRepository.running(db, c, w.heavyUserId);
    },
    "time: an item's total and first page": async (db, c) => {
        await TimeEntryRepository.itemTotals(db, c, w.timeItemId, w.heavyUserId);
        return TimeEntryRepository.itemPage(db, c, w.timeItemId, { limit: 50 });
    },
    "time: a week's sums": (db, c) => TimeEntryRepository.weekSums(db, c, w.heavyUserId, dateOnlyValue(w.timeWeek), dateOnlyValue(addDays(w.timeWeek, 6))),
    'time: totals of a quarter by person and by project': async (db, c) => {
        const window = { from: dateOnlyValue(addDays(w.timeWeek, -84)), to: dateOnlyValue(addDays(w.timeWeek, 6)) };
        await TimeEntryRepository.totals(db, c, window, 'person', 2_001);
        await TimeEntryRepository.countTotalsGroups(db, c, window, 'project');
        return TimeEntryRepository.totals(db, c, window, 'project', 2_001);
    },
    "time: a quarter's priced lines": (db, c) =>
        TimeEntryRepository.amountLines(db, c, { from: dateOnlyValue(addDays(w.timeWeek, -84)), to: dateOnlyValue(addDays(w.timeWeek, 6)) }, 'project'),
    // Thirty days, as Islestone's check of its export reads.
    "time: a month's export": (db, c) => TimeEntryRepository.forExport(db, c, { from: dateOnlyValue(addDays(w.timeWeek, -23)), to: dateOnlyValue(addDays(w.timeWeek, 6)) }, 50_001),
    'time: who the Monday reminder asks': async (db, c) => {
        const members = await db.tenantMembership.findMany({ where: { tenantId: c.tenantId, status: 'ACTIVE' }, select: { userId: true } });
        return TimeEntryRepository.whoRecordedIn(db, c, members.map((m) => m.userId), dateOnlyValue(w.timeWeek), dateOnlyValue(addDays(w.timeWeek, 6)));
    },
    // Fifty weeks of the member with the most entries: more than any page of real people holds.
    // A21b: the counted work and the counts beside it, for every member (overdue work included) and for the heavy
    // member alone; the time on the counted items; the default, the capacity rows and the time-off dates.
    'workload: open assigned items of every member over 12 weeks': async (db, c) => {
        const v = await visibleProjects(c, db);
        await WorkItemRepository.workloadUnplacedCounts(db, c, v, { take: 50_000 });
        return WorkItemRepository.listForWorkload(db, c, v, { take: 20_001 });
    },
    'workload: one person, two weeks': async (db, c) => {
        const v = await visibleProjects(c, db);
        await WorkItemRepository.workloadUnplacedCounts(db, c, v, { assigneeIds: [w.heavyUserId], take: 50_000 });
        return WorkItemRepository.listForWorkload(db, c, v, { assigneeIds: [w.heavyUserId], take: 20_001 });
    },
    'workload: the time on the counted items': async (db, c) => {
        const items = await WorkItemRepository.listForWorkload(db, c, await visibleProjects(c, db), { take: 20_001 });
        return TimeEntryRepository.totalsForItems(db, c, items.map((i) => i.id));
    },
    'workload: capacity and time-off dates in a window': async (db, c) => {
        const people = await PmMemberRepository.workloadPeople(db, c, { active: 'all' }, 501);
        const from = new Date().toISOString().slice(0, 10);
        return WorkloadRepository.capacityInputs(db, c, { userIds: people.map((p) => p.userId), from, to: addDays(from, 83), rowsTake: 20_000, timeOffTake: 100_000 });
    },
    // The Records tab (A33b): a project's Started ones, every visible project's, one checklist's, and the page's counts;
    // the Checklists tab's own list rides along (Islestone's decision 528; `Checklist` is not a guarded table).
    'checklist records: the list and its counts': async (db, c) => {
        const v = await visibleProjects(c, db);
        await ChecklistRepository.list(db, c, { kind: 'project', projectId: w.projectId });
        const started = await ChecklistRecordRepository.list(db, c, v, { projectId: w.projectId, status: 'STARTED' }, 51);
        const all = await ChecklistRecordRepository.list(db, c, v, {}, 51);
        await ChecklistRecordRepository.list(db, c, v, { checklistId: w.checklistId }, 51);
        await ChecklistRecordRepository.countsFor(db, c, started);
        return ChecklistRecordRepository.countsFor(db, c, all);
    },
    // As `getChecklistRecord` reads the 300-check record.
    'checklist record: its results and evidence (300 checks)': async (db, c) => {
        const header = await ChecklistRecordRepository.header(db, c, await visibleProjects(c, db), w.recordId);
        await ChecklistRecordRepository.versionSections(db, c, header!.versionId);
        await ChecklistRecordRepository.versionChecks(db, c, header!.versionId);
        await ChecklistRecordRepository.signOffs(db, c, w.recordId, { live: true });
        const results = await ChecklistRecordRepository.results(db, c, w.recordId);
        const { counts } = await ChecklistRecordRepository.evidenceOf(db, c, w.recordId);
        // One result's own list, as its row on the page opens it.
        await FileRepository.listCheckResultAttachments(db, c, [...counts.keys()][0]!);
        return results;
    },
    'checklist records: against an item, and "Opened from"': async (db, c) => {
        await ChecklistRecordRepository.list(db, c, await visibleProjects(c, db), { workItemId: w.recordItemId }, 51);
        await ChecklistRecordRepository.countForItem(db, c, w.recordItemId);
        return ChecklistRecordRepository.resultsNamingItem(db, c, w.recordItemId);
    },
    'checklist record PDF: its evidence files (300 checks)': (db, c) => ChecklistRecordRepository.evidenceFilesOf(db, c, w.recordId),
    'checklist record PDFs: those to file, or to draw once more': (db, c) => ChecklistRecordRepository.pdfsDue(db, c, new Date(), new Date(Date.now() - PDF_WINDOW_MS)),
    'checklist records: the completed ones nobody was told of': (db, c) =>
        ChecklistRecordRepository.sendsDue(db, c, { completedBefore: new Date(), since: new Date(0), pdfsAwaitedSince: new Date(Date.now() - PDF_WINDOW_MS) }),
    // The chunk's hundred items; the walks' first page from the import's start.
    "imports: a chunk's records by source id": (db, c) => ImportedEntityRepository.findMany(db, c, { sourceKind: 'CSV', sourceWorkspaceId: w.imported.sourceWorkspaceId }, 'WORK_ITEM', w.imported.sourceEntityIds),
    'imports: the staged walk': (db, c) => ImportStagedRepository.page(db, c, w.imported.importId, 0, 500),
    "imports: the palette's lookup by a source key": (db, c) => ImportedEntityRepository.itemIdBySourceKey(db, c, w.imported.sourceKey),
    "imports: the undo's walk": async (db, c) => {
        const v = await visibleProjects(c, db);
        const ids = (await ImportedEntityRepository.firstWrittenBy(db, c, w.imported.importId, 'WORK_ITEM', null, 100)).map((e) => e.recordId);
        await WorkItemRepository.importStates(db, c, v, ids);
        return WorkItemRepository.liveChildrenOf(db, c, v, ids);
    },
    "imports: what an undo's items were worked on": async (db, c) => {
        const ids = (await ImportedEntityRepository.firstWrittenBy(db, c, w.imported.importId, 'WORK_ITEM', null, 100)).map((e) => e.recordId);
        await WorkItemRepository.workedOn(db, c, ids);
        return TimeEntryRepository.itemsWithTime(db, c, ids);
    },
    "imports: an item's imported changes": async (db, c) => {
        await ImportedChangeRepository.forItem(db, c, w.imported.changedItemId, null, 101);
        return ImportedEntityRepository.sourceOfItem(db, c, w.imported.changedItemId);
    },
    'imports: whether one names an item': (db, c) => ImportedEntityRepository.namesItem(db, c, w.itemId),
    'imports: the files a page of items holds': async (db, c) => {
        const ids = (await ImportedEntityRepository.firstWrittenBy(db, c, w.imported.importId, 'WORK_ITEM', null, 100)).map((e) => e.recordId);
        return FileRepository.countOwnOfItems(db, c, [w.attachedItemId, ...ids]);
    },
    // The webhook's read, before any workspace is known; an hour of one address and a day of the workspace (A38a).
    'email comments: an address by token hash': (db) => CommentEmailRepository.addressByTokenHash(db, w.commentAddress.tokenHash),
    "email comments: the throttles' counts": async (db, c) => {
        await CommentEmailRepository.countInboundSince(db, c, new Date(Date.now() - 3_600_000), w.commentAddress.id);
        return CommentEmailRepository.countInboundSince(db, c, new Date(Date.now() - DAY_MS));
    },
    'email comments: due and stale replies': (db, c) => CommentEmailRepository.stalePending(db, c, new Date(Date.now() - 15 * 60_000), new Date()),
    'email comments: the purge page': (db, c) => CommentEmailRepository.purgeableInboundPage(db, c, new Date(Date.now() - 30 * DAY_MS)),
    'email comments: expired addresses': (db, c) => CommentEmailRepository.expiredAddressPage(db, c, new Date()),
    "time: a page of weeks' sums": (db, c) => TimeEntryRepository.sumsForWeeks(db, c, Array.from({ length: 50 }, (_, i) => ({ userId: w.heavyUserId, weekStart: dateOnlyValue(addDays(w.timeWeek, -7 * i)) }))),
    // ── What grows by use (A41a) ─────────────────────────────────────────
    'my work: watching': (db, c) => list({ watching: 'me', stateCategory: open })(db, c),
    'job: review reminders': (db, c) => ReviewRepository.dueReviewCandidates(db, c, soon(), null, 500),
    'counts: items in a state': async (db, c) => {
        await TeamRepository.countItemsInState(db, c, w.stateId);
        await ReviewRepository.itemsInStateRequiringReview(db, c, w.stateId);
        await WorkItemRepository.lockInState(db, c, w.stateId);
    },
    "removal: a member's items": (db, c) => WorkItemMemberRepository.lockItemsNamingMember(db, c.tenantId, w.heavyUserId),
    "counts: a goal's own items": async (db, c) => WorkItemRepository.countsByGoals(db, c, await visibleProjects(c, db), w.goalIds.slice(0, 1)),
    "roadmap: the aggregate over the workspace's goals": async (db, c) => WorkItemRepository.roadmapAggregate(db, c, await visibleProjects(c, db), { projectIds: w.goalProjectIds, goalIds: w.goalIds }),
    "list: a goal's items (its project's or their own)": (db, c) => list({ goalId: 'g', goalScope: { projectIds: [w.projectId, w.bigProjectId], goalIds: w.goalIds.slice(0, 3) } })(db, c),
    "automations: the dispatcher's rules for an event": (db, c) => AutomationRuleRepository.listForEvent(db, c, 'WORK_ITEM_STATE_CHANGED', { projectId: w.projectId, heardByAll: true }, 100),
    'automations: the execution log, newest first': (db, c) => AutomationExecutionRepository.page(db, c, { kind: 'ALL' }, {}, undefined, 51),
    // A status the seed's log holds, and one nothing has: the read that finds nothing ends early too (A41d).
    'automations: the execution log, by a status': async (db, c) => {
        const failed = await AutomationExecutionRepository.page(db, c, { kind: 'ALL' }, { status: 'FAILED' }, undefined, 51);
        const none = await AutomationExecutionRepository.page(db, c, { kind: 'ALL' }, { status: 'CANCELLED' }, undefined, 51);
        if (failed.length !== 51 || none.length !== 0) throw new Error('pm-perf: the seeded log has no failed execution, or a cancelled one');
    },
    "automations: a rule's executions": (db, c) => AutomationExecutionRepository.page(db, c, { kind: 'ALL' }, { ruleId: w.ruleId }, undefined, 51),
    'automations: the figures of 90 days': (db, c) => AutomationExecutionRepository.measuredSince(db, c, { kind: 'ALL' }, daysAgo(90), AUTOMATION_ANALYTICS_MAX_ROWS + 1),
    'automations: the watchdog and the waiting events': async (db, c) => {
        await AutomationExecutionRepository.runningSince(db, c, daysAgo(0), 100);
        await AutomationExecutionRepository.pendingSince(db, c, daysAgo(0), 100);
        await AutomationEventRepository.waiting(db, c, daysAgo(0), new Date(), 100);
    },
    'automations: the purge page': (db, c) => AutomationExecutionRepository.purgePage(db, c, daysAgo(80), 500),
    "webhooks: a webhook's log, all and failed": async (db, c) => {
        await WebhookRepository.listPage(db, c.tenantId, w.webhookId, {}, null, 50);
        await WebhookRepository.listPage(db, c.tenantId, w.webhookId, { status: 'FAILED' }, null, 50);
    },
    "webhooks: a week's failed ones, to send again": (db, c) => WebhookRepository.failedInWindow(db, c.tenantId, w.webhookId, daysAgo(7), new Date(), 500),
    'webhooks: the sweep, and how many are being sent': async (db, c) => {
        await WebhookRepository.dueBefore(db, c.tenantId, new Date(), 100);
        await WebhookRepository.lapsedSending(db, c.tenantId, new Date(), 100);
        await WebhookRepository.countSending(db, c.tenantId, w.webhookId, new Date());
    },
    'webhooks: the purge page': (db, c) => WebhookRepository.purgePage(db, c.tenantId, daysAgo(20), 500),
    "intake: a project's queue and the counts": async (db, c) => {
        const v = await visibleProjects(c, db);
        await IntakeRepository.listRequests(db, c, v, { projectId: w.projectId, statuses: ['PENDING'] }, { limit: 50 });
        await IntakeRepository.countPendingByProject(db, c, v);
    },
    // The reads of `findSimilarToRequest`, whose own transaction this one's plans would not see.
    'intake: what is like a request': async (db, c) => {
        const v = await visibleProjects(c, db);
        await IntakeRepository.listOpenTexts(db, c, v, w.itemId, REQUESTS_COMPARED);
        const titles = await WorkItemRepository.titleFullTextIds(db, c, v, LIKE_REQUEST, ITEM_TITLES_COMPARED);
        const contents = (await SearchVectorRepository.matchItems(db, c, v, LIKE_REQUEST, ITEMS_COMPARED / 2)).matches.map((m) => m.workItemId);
        const ids = [...new Set([...contents, ...titles])];
        await WorkItemRepository.findSearchRows(db, c, v, ids);
        return WorkItemRepository.searchSnippetSources(db, c, v, { descriptionItemIds: ids.slice(0, ITEMS_COMPARED), commentIds: [] });
    },
    'intake: the snoozed to wake': (db, c) => IntakeRepository.listDueSnoozed(db, c, new Date()),
    'intake: the purge page': (db, c) => IntakeRepository.purgeDecided(db, c, { statuses: ['DECLINED', 'MERGED'], before: daysAgo(30) }),
    'weeks: to approve, and those decided': async (db, c) => {
        await TimesheetRepository.page(db, c, { kind: 'SUBMITTED' }, { limit: 50 });
        await TimesheetRepository.page(db, c, { kind: 'DECIDED', since: daysAgo(90) }, { limit: 50 });
    },
    "pages: a page's versions": (db, c) => PageVersionRepository.list(db, c, w.versionedPageId, 200),
    'job: the page versions to thin': (db, c) => PageVersionRepository.compactionCandidates(db, c, { olderThan: daysAgo(PAGE_VERSION_KEEP_ALL_DAYS), cap: PAGE_VERSION_AUTOMATIC_CAP, afterPageId: null, take: PAGE_VERSION_COMPACTION_BATCH }),
    'inbox: a page, and the unread count': async (db, c) => {
        await PmInboxRepository.page(db, c, { view: 'all', take: 51 });
        await PmInboxRepository.unreadKeys(db, c, INBOX_COUNT_CAP);
    },
    'private projects: the bells of whoever lost one, and what they name': async (db, c) => {
        await PmInboxRepository.keptBellsOf(db, c, w.memberIds, null, 500);
        await PmInboxRepository.projectsOfSubjects(db, c, w.namedItemIds.map((id) => ({ kind: 'workItem', id })));
        await WorkItemRepository.projectIdsOf(db, c, w.namedItemIds);
    },
    'private projects: what a change of who sees one ends': async (db, c) => {
        const held = await ProjectHoldingsRepository.heldIn(db, c, w.bigProjectId);
        if (held.length === 0) throw new Error('pm-perf: nobody is named in the big project');
        await ProjectHoldingsRepository.around(db, c, w.bigProjectId, new Date());
    },
    'a guest: whom their project names': async (db, c) => {
        if ((await PmMemberRepository.namedIn(db, c, [w.bigProjectId])).length === 0) throw new Error('pm-perf: nobody is named in the big project');
    },
    'job: the clean-up of a project people lost': async (db, c) => {
        const named = await ProjectHoldingsRepository.namedOnItemsOf(db, c, w.bigProjectId);
        const page = await ProjectHoldingsRepository.itemsHeldBy(db, c, w.bigProjectId, named, { after: null }, 1_000);
        if (page.length < 25) throw new Error('pm-perf: the big project has no page of items that name somebody');
        await ProjectHoldingsRepository.itemsHeldBy(db, c, w.bigProjectId, named, { among: page.slice(0, 25) }, 25);
        await ProjectHoldingsRepository.heldOn(db, c, page.slice(0, 25));
        await ProjectHoldingsRepository.heldBesideItems(db, c, w.bigProjectId);
    },
    "job: the digest's unread notices": (db, c) => PmInboxRepository.unreadSince(db, c, { userIds: w.memberIds, types: ['PM_WORK_ITEM_COMMENTED'], since: daysAgo(1), until: new Date(), take: 500 }),
    'job: the notice purge page': (db, c) => PmInboxRepository.purgeExpired(db, c, { doneBefore: daysAgo(80), readBefore: daysAgo(85) }, 500),
    // ── What the knowledge index has (6.5b2) ─────────────────────────────
    // One text, as nearly every write marks, with the index open and closed.
    'knowledge: the mark of one edit': async (db, c) => {
        const sources = [{ workItemId: w.itemId, commentId: null }];
        await KnowledgeSourceRepository.markDue(db, c, { sources }, { addNew: true });
        await KnowledgeSourceRepository.markDue(db, c, { sources }, { addNew: false });
    },
    // A bulk act's hundred texts, and everything on a hundred records whose place or life changed, items and pages.
    'knowledge: the marks of a bulk act': async (db, c) => {
        const sources = w.blockedIds.map((workItemId) => ({ workItemId, commentId: null }));
        await KnowledgeSourceRepository.markDue(db, c, { sources, workItemIds: w.namedItemIds, pageIds: w.pageIds }, { addNew: true });
    },
    "knowledge: what a move or a purge of a hundred records names, and a project's pages": async (db, c) => {
        const on = await KnowledgeSourceRepository.knownOn(db, c, { workItemIds: w.namedItemIds, pageIds: w.pageIds });
        const ofPages = await KnowledgeSourceRepository.knownOnPagesOf(db, c, w.bigProjectId);
        if (on.length < 100 || ofPages.length === 0) throw new Error('pm-perf: the seeded knowledge rows name none of these records');
    },
    "job: the knowledge index's next texts": async (db, c) => {
        if ((await KnowledgeSourceRepository.listDue(db, c, { take: 50 })).length !== 50) throw new Error('pm-perf: fewer than a pass of the seeded texts is due');
    },
    "job: the knowledge upkeep's walk, a page of each kind": async (db, c) => {
        for (const kind of KNOWLEDGE_KINDS) {
            const { missing, outdated } = await KnowledgeSourceRepository.behind(db, c, kind, 'c', 1_000);
            if (missing.length + outdated.length === 0) throw new Error(`pm-perf: the walk found nothing of ${kind}`);
            await KnowledgeSourceRepository.known(db, c, kind, missing);
        }
    },
    "job: the knowledge upkeep's rows for what it found": async (db, c) => {
        for (const kind of KNOWLEDGE_KINDS) {
            const { missing, outdated } = await KnowledgeSourceRepository.behind(db, c, kind, 'c', 1_000);
            await KnowledgeSourceRepository.add(db, c, kind, missing);
            await KnowledgeSourceRepository.markOutdated(db, c, outdated);
        }
    },    // ── The workspace's export (8.3a) ────────────────────────────────────
    // As its job reads them: the first page of each kind that grows by the thousand, and the one after it. Not the
    // checklist records: a page of them holds half of the seed's check results, which are rightly read in one go.
    'job: the export, two pages of each large kind': async (db, c) => {
        const scope = { tenantId: c.tenantId, userId: c.userId };
        for (const kind of ['items', 'item-history', 'comments', 'page-versions', 'time-entries', 'files'] as const) {
            const { nextCursor } = await readPmExportPage(db, scope, kind, null, 200);
            if (nextCursor === null) throw new Error(`pm-perf: the seed has one page at most of ${kind}`);
            await readPmExportPage(db, scope, kind, nextCursor, 200);
        }
    },
};

/** The rows the runners name, read through the owning client from the seed's fixed names. */
async function loadWorld(tenantId: string, heavyUserId: string): Promise<PerfWorld> {
    const project = async (i: number) => withTeam(await prisma.project.findFirstOrThrow({ where: { tenantId, keyPrefix: projectPrefix(i) }, select: { id: true, teamId: true } }));
    const small = await project(1);
    const big = await project(0);
    const item = (number: number) => prisma.workItem.findFirstOrThrow({ where: { tenantId, projectId: big.id, number }, select: { id: true } });
    const label = await prisma.label.findFirstOrThrow({ where: { tenantId, teamId: small.teamId, name: SEEDED.LABELS[0] }, select: { id: true } });
    const state = await prisma.workflowState.findFirstOrThrow({ where: { tenantId, teamId: big.teamId, name: 'Todo' }, select: { id: true } });
    const deleted = await prisma.workItem.findFirstOrThrow({ where: { tenantId, deletionId: { not: null } }, select: { deletionId: true }, orderBy: { id: 'asc' } });
    const stage = await prisma.customField.findFirstOrThrow({
        where: { tenantId, projectId: small.id, name: 'Stage' },
        select: { id: true, options: { select: { id: true }, orderBy: { sortKey: 'asc' }, take: 1 } },
    });
    const milestone = await prisma.milestone.findFirstOrThrow({ where: { tenantId, projectId: small.id }, orderBy: { sortKey: 'asc' }, select: { id: true } });
    const [timed] = await prisma.timeEntry.groupBy({ by: ['workItemId'], where: { tenantId, workItemId: { not: null } }, _count: { _all: true }, orderBy: [{ _count: { workItemId: 'desc' } }, { workItemId: 'asc' }], take: 1 });
    const [waitedOn] = await prisma.workItem.groupBy({ by: ['waitingOnFirmId'], where: { tenantId, waitingOnFirmId: { not: null } }, _count: { _all: true }, orderBy: [{ _count: { waitingOnFirmId: 'desc' } }, { waitingOnFirmId: 'asc' }], take: 1 });
    const cycle = await prisma.cycle.findFirstOrThrow({ where: { tenantId, teamId: big.teamId, completedAt: null }, orderBy: { number: 'asc' }, select: { id: true } });
    return {
        projectId: small.id,
        bigProjectId: big.id,
        labelId: label.id,
        stateId: state.id,
        heavyUserId,
        firmId: waitedOn!.waitingOnFirmId!,
        itemId: (await item(1)).id,
        leafId: (await item(6)).id,
        deletionId: deleted.deletionId!,
        selectFieldId: stage.id,
        optionId: stage.options[0]!.id,
        cycleId: cycle.id,
        milestoneId: milestone.id,
        teamId: big.teamId,
        ...(await blocksOf(tenantId, small.id)),
        ...(await pagesOf(tenantId, small.id)),
        ...(await referencesOf(tenantId)),
        timeWeek: addDays(weekStartOf(new Date().toISOString().slice(0, 10)), -14),
        timeItemId: timed!.workItemId!,
        ...(await recordsOf(tenantId)),
        imported: await importOf(tenantId),
        commentAddress: await commentAddressOf(tenantId),
        ...(await growthOf(tenantId)),
        pageIds: (await prisma.page.findMany({ where: { tenantId, deletedAt: null }, orderBy: { id: 'desc' }, select: { id: true }, take: 100 })).map((p) => p.id),
    };
}

/** A41a: the rows the runners over what grows by use name. */
async function growthOf(tenantId: string): Promise<Pick<PerfWorld, 'goalIds' | 'goalProjectIds' | 'ruleId' | 'webhookId' | 'versionedPageId' | 'memberIds'>> {
    const goals = await prisma.goal.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true }, take: 100 });
    const projects = await prisma.project.findMany({ where: { tenantId, deletedAt: null }, orderBy: { id: 'asc' }, select: { id: true }, take: 500 });
    const members = await prisma.tenantMembership.findMany({ where: { tenantId, status: 'ACTIVE' }, orderBy: { userId: 'asc' }, select: { userId: true }, take: 50 });
    const [rule] = await prisma.pmAutomationExecution.groupBy({ by: ['ruleId'], where: { tenantId }, _count: { _all: true }, orderBy: [{ _count: { ruleId: 'desc' } }, { ruleId: 'asc' }], take: 1 });
    const [webhook] = await prisma.webhookDelivery.groupBy({ by: ['webhookId'], where: { tenantId }, _count: { _all: true }, orderBy: [{ _count: { webhookId: 'desc' } }, { webhookId: 'asc' }], take: 1 });
    const [version] = await prisma.pageVersion.groupBy({ by: ['pageId'], where: { tenantId }, _count: { _all: true }, orderBy: [{ _count: { pageId: 'desc' } }, { pageId: 'asc' }], take: 1 });
    if (goals.length === 0 || !rule || !webhook || !version) throw new Error('pm-perf: no seeded goals, rules, webhooks or page versions (run the seed again)');
    return { goalIds: goals.map((g) => g.id), goalProjectIds: projects.map((p) => p.id), ruleId: rule.ruleId, webhookId: webhook.webhookId, versionedPageId: version.pageId, memberIds: members.map((m) => m.userId) };
}

/** A38a: the address the comment email runners read. */
async function commentAddressOf(tenantId: string): Promise<PerfWorld['commentAddress']> {
    const seeded = await seededCommentAddress(tenantId);
    if (!seeded) throw new Error('pm-perf: no seeded comment address (run the seed again)');
    return seeded;
}

/** A39a: the import the import runners read. */
async function importOf(tenantId: string): Promise<PerfWorld['imported']> {
    const seeded = await seededImport(tenantId);
    if (!seeded) throw new Error('pm-perf: no seeded import (run the seed again)');
    return seeded;
}

/** A33b: the rows the checklist runners name. */
async function recordsOf(tenantId: string): Promise<Pick<PerfWorld, 'checklistId' | 'recordId' | 'recordItemId'>> {
    const seeded = await seededRecords(tenantId);
    if (!seeded) throw new Error('pm-perf: no seeded checklist records (run the seed again)');
    return seeded;
}

/** A15: the project's first item that blocks another, and the next hundred items it may push. */
async function blocksOf(tenantId: string, projectId: string): Promise<Pick<PerfWorld, 'blockingId' | 'blockedIds'>> {
    const from = await prisma.workItem.findFirstOrThrow({
        where: { tenantId, projectId, deletedAt: null, relationsFrom: { some: { type: 'BLOCKS' } } },
        orderBy: { number: 'asc' },
        select: { id: true, number: true },
    });
    const later = await prisma.workItem.findMany({ where: { tenantId, projectId, number: { gt: from.number } }, orderBy: { number: 'asc' }, select: { id: true }, take: 100 });
    return { blockingId: from.id, blockedIds: later.map((x) => x.id) };
}

/** A24: the project's first top-level page that has subpages, and one of its deepest live pages. */
async function pagesOf(tenantId: string, projectId: string): Promise<Pick<PerfWorld, 'pageParentId' | 'pageLeafId'>> {
    const parent = await prisma.page.findFirstOrThrow({
        where: { tenantId, projectId, parentId: null, deletedAt: null, children: { some: { deletedAt: null } } },
        orderBy: [{ sortKey: 'asc' }, { id: 'asc' }],
        select: { id: true },
    });
    const [leaf] = await prisma.$queryRaw<Array<{ id: string }>>`
        WITH RECURSIVE down AS (
            SELECT "id", 1 AS level FROM pm."Page" WHERE "tenantId" = ${tenantId} AND "projectId" = ${projectId} AND "parentId" IS NULL
            UNION ALL
            SELECT c."id", d.level + 1 FROM pm."Page" c JOIN down d ON c."parentId" = d."id" WHERE c."tenantId" = ${tenantId} AND c."deletedAt" IS NULL
        )
        SELECT "id" FROM down ORDER BY level DESC, "id" LIMIT 1`;
    return { pageParentId: parent.id, pageLeafId: leaf!.id };
}

/** A26a: the item the most pages name, and a chips' batch of items; A26b: the page with the most comments; A31b, A32a: the item and the page with the most files. */
async function referencesOf(tenantId: string): Promise<Pick<PerfWorld, 'mentionedItemId' | 'namedItemIds' | 'commentedPageId' | 'attachedItemId' | 'attachedPageId'>> {
    const hot = await mostNamedItem(tenantId);
    if (!hot) throw new Error('pm-perf: no page names a work item (run the seed again)');
    const items = await prisma.pageItemMention.findMany({ where: { tenantId }, distinct: ['workItemId'], orderBy: { workItemId: 'asc' }, select: { workItemId: true }, take: WORK_ITEM_REFS_MAX });
    const busy = await busiestPage(tenantId);
    if (!busy) throw new Error('pm-perf: no page has a comment (run the seed again)');
    const attached = await mostAttachedItem(tenantId);
    if (!attached) throw new Error('pm-perf: no item holds a file (run the seed again)');
    const attachedPage = await mostAttachedPage(tenantId);
    if (!attachedPage) throw new Error('pm-perf: no page holds a file (seed a new database)');
    return { attachedItemId: attached.id, attachedPageId: attachedPage.id, commentedPageId: busy.id, mentionedItemId: hot.id, namedItemIds: items.map((i) => i.workItemId) };
}

const shape: Shape = shapeOf(process.env.PM_PERF_SHAPE ?? '10k');
let ctx: RequestContext;

beforeAll(async () => {
    const seeded = await seededOwner(shape);
    ctx = seeded.ctx;
    w = await loadWorld(ctx.tenantId, seeded.ownerId);
    // Islestone's deterministic statistics, so a plan does not flip between runs: the visibility map set (an index-only
    // scan fetches no heap page at random), and ANALYZE sampling every row at 10k (300 x 1,000 rows), where the default
    // target samples 30,000 at random and the same query could take another plan the next night.
    await prisma.$executeRawUnsafe('VACUUM (INDEX_CLEANUP ON, PARALLEL 0)');
    await prisma.$transaction(
        async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL default_statistics_target = 1000');
            await tx.$executeRawUnsafe('ANALYZE');
        },
        { timeout: 600_000 },
    );
}, 900_000);

/** Every query's verdict and its plans, for the table a run ends with. */
const verdicts: Array<{ name: string; verdict: PlanVerdict; budget: number | null }> = [];
const trees: Record<string, CapturedPlan[]> = {};

afterAll(async () => {
    await prisma.$disconnect();
    // Islestone's table (its issue #166): a check that fails on its plan never reaches its buffers, so the job's log is
    // where a failing night's figures live.
    const lines = [
        `### PM plan checks (${shape.name})`,
        '',
        '| Query | Statements | Buffers / budget | Indexes | Seq scans |',
        '|---|---:|---:|---|---|',
        ...verdicts.map(({ name, verdict, budget }) => `| ${name} | ${verdict.statements} | ${verdict.buffers} / ${budget} | ${verdict.indexes.join(', ')} | ${verdict.seqScans.join(', ') || 'none'} |`),
        '',
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
    // Every statement's full plan, for reading a failure.
    if (process.env.PM_PERF_REPORT_DIR) {
        mkdirSync(process.env.PM_PERF_REPORT_DIR, { recursive: true });
        writeFileSync(`${process.env.PM_PERF_REPORT_DIR}/plan-trees.json`, JSON.stringify(trees, null, 2));
    }
});

/** Runs what deletes in a transaction that never commits, so the next run reads the same rows. */
async function undone(run: Runner): Promise<void> {
    const rollback = new Error('rolled back');
    await runInPmContext(ctx, async (db) => {
        await run(db, ctx);
        throw rollback;
    }).catch((err: unknown) => {
        if (err !== rollback) throw err;
    });
}

describe(`the PM module's plan checks (${process.env.PM_PERF_SHAPE ?? '10k'})`, () => {
    it('the seed holds its shape', async () => {
        await expect(verifyShape(shape)).resolves.toEqual([]);
    });

    it('the workspace holds PM for the run (MODULE_PREVIEW_PM_TENANTS names it)', () => {
        expect(ctx.heldModules ?? []).toContain('PM');
    });

    it('the capture sees a statement run as app_user under row-level security', async () => {
        const plans = await capturePlans(() => runInPmReadContext(ctx, (db) => db.tenantMembership.count({ where: { tenantId: ctx.tenantId } })));
        const counted = plans.filter((p) => /"TenantMembership"/.test(p.query));
        expect(counted.length).toBeGreaterThanOrEqual(1);
        expect(counted[0]!.plan['Node Type']).toBeTruthy();
    });

    it('every listed query has a runner, and every runner a listed query', () => {
        expect(Object.keys(RUNNERS).sort()).toEqual(PM_PLAN_CHECKED_QUERIES.map((q) => q.name).sort());
    });

    // Islestone's budget (docs/porting/maps/3.1.md, "Performance"): the module gate's own reads are not the timeline's.
    it("the timeline's read asks the module's tables at most 8 statements, context rows included", async () => {
        let context = 0;
        const plans = await capturePlans(async () => {
            context = (await getWorkItemTimeline(ctx, { projectId: w.projectId, stateCategory: open })).rows.filter((r) => r.context).length;
        });
        expect(context).toBeGreaterThan(0);
        const statements = plans.filter((p) => /\bpm"?\."/.test(p.query)).length;
        expect(statements).toBeGreaterThanOrEqual(6);
        expect(statements).toBeLessThanOrEqual(8);
    });

    // Islestone counts the calendar's statements the same way (its 3.3a).
    it("the calendar's read asks the module's tables at most 8 statements", async () => {
        const { from, to } = monthGrid();
        let items = 0;
        const plans = await capturePlans(async () => {
            items = (await getWorkItemCalendar(ctx, { projectId: w.projectId, from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) })).items.length;
        });
        expect(items).toBeGreaterThan(0);
        const statements = plans.filter((p) => /\bpm"?\."/.test(p.query)).length;
        expect(statements).toBeGreaterThanOrEqual(5);
        expect(statements).toBeLessThanOrEqual(8);
    });

    // Islestone counts the workload's statements the same way (its 3.5b and 3.5c).
    it('the workload read and an over-capacity cell ask the module\'s tables at most 8 statements each', async () => {
        const count = async (read: () => Promise<unknown>) => (await capturePlans(async () => void (await read()))).filter((p) => /\bpm"?\."/.test(p.query)).length;
        let people = 0;
        const page = await count(async () => (people = (await getWorkload(ctx, { weeks: 12 })).people.length));
        // The heavy member's first week over capacity: the read that also works out the ways to rebalance.
        const mine = (await getWorkload(ctx, { userId: w.heavyUserId, weeks: 12 })).people[0]!;
        const week = addDays(weekStartOf(new Date().toISOString().slice(0, 10)), 7 * mine.over.findIndex((minutes) => minutes > 0));
        let offered = 0;
        const cell = await count(async () => (offered = (await getWorkloadCell(ctx, { userId: w.heavyUserId, week })).rebalance?.items.length ?? 0));
        expect(people).toBe(shape.members);
        expect(offered).toBeGreaterThan(0);
        expect(Math.min(page, cell)).toBeGreaterThanOrEqual(4);
        expect(Math.max(page, cell)).toBeLessThanOrEqual(8);
    });

    // Islestone counts each analytics read's statements, at most 7 (its 3.6a): one project's twelve weeks.
    it('each analytics read asks the module\'s tables at most 7 statements', async () => {
        const window = analyticsWindow();
        const query = { projectId: w.projectId, from: window.from.toISOString().slice(0, 10), to: window.asOf.toISOString().slice(0, 10) };
        const statementsOf = async (read: () => Promise<unknown>) => (await capturePlans(read)).filter((p) => /\bpm"?\."/.test(p.query)).length;
        let done = 0;
        const counted = {
            counts: await statementsOf(async () => {
                done = (await getAnalyticsCounts(ctx, query)).doneInWindow;
            }),
            throughput: await statementsOf(() => getThroughput(ctx, query)),
            durations: await statementsOf(() => getDurations(ctx, query)),
            flow: await statementsOf(() => getFlow(ctx, { ...query, burnUp: true })),
            waiting: await statementsOf(() => getTimeWaiting(ctx, query)),
        };
        expect(done).toBeGreaterThan(0);
        expect(Object.entries(counted).filter(([, n]) => n < 3 || n > 7)).toEqual([]);
    });

    // Islestone's budgets (its 3.6c): a forecast at most 8 statements, a cycle's at most 9.
    it("a forecast asks the module's tables at most 8 statements, a cycle's at most 9", async () => {
        const answers: ForecastResponse[] = [];
        const statementsOf = async (query: ForecastQuery) => (await capturePlans(async () => void answers.push(await getForecast(ctx, { ...query, record: true })))).filter((p) => /\bpm"?\."/.test(p.query)).length;
        const counted = {
            project: await statementsOf({ projectId: w.bigProjectId, priority: 'URGENT' }),
            workspace: await statementsOf({ basedOn: 'workspace' }),
            cycle: await statementsOf({ teamId: w.teamId, cycleId: w.cycleId }),
        };
        // The project's forecast gave dates and its own record, so every read was asked.
        expect(answers[0]!.refused).toBeNull();
        expect(answers[0]!.record.status).toBe('SHOWN');
        expect(Math.min(...Object.values(counted))).toBeGreaterThanOrEqual(5);
        expect(Math.max(counted.project, counted.workspace)).toBeLessThanOrEqual(8);
        expect(counted.cycle).toBeLessThanOrEqual(9);
    });

    for (const q of PM_PLAN_CHECKED_QUERIES) {
        it(`${q.name}: no sequential scan of a guarded table, its indexes, within its budget`, async () => {
            const run = RUNNERS[q.name]!;
            const plans = await capturePlans(() => (q.deletes ? undone(run) : (q.locks ? runInPmContext : runInPmReadContext)(ctx, (db) => run(db, ctx))));
            const verdict = judgePlans(plans, q.indexes);
            const budget = bufferBudgetAt(q, shape.name);
            trees[q.name] = plans;
            verdicts.push({ name: q.name, verdict, budget });
            expect(verdict.statements).toBeGreaterThan(0);
            expect(verdict.seqScans).toEqual([]);
            expect(verdict.missingIndexes).toEqual([]);
            expect(conditionMisses(plans, q.conditions ?? [])).toEqual([]);
            if (budget !== null) expect(verdict.buffers).toBeLessThanOrEqual(Math.max(budget, q.overBudget?.upTo ?? 0));
        });
    }
});
